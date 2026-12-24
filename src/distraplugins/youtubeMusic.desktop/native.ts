/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { CspPolicies, ImageSrc } from "@main/csp";
import { EXTENSION_CACHE_DIR } from "@main/utils/constants";
import { app, BrowserWindow, type IpcMainInvokeEvent, net, session, shell } from "electron";
import { mkdir, writeFile } from "fs/promises";
import { join } from "path";

import type {
    PlayerPlaybackState,
    ResolvedTrack,
    SearchPlaylistResult,
    SearchSongResult,
    TrackQuery,
} from "./types";

CspPolicies["*.googleusercontent.com"] = ImageSrc;
CspPolicies["*.ytimg.com"] = ImageSrc;
CspPolicies["*.ggpht.com"] = ImageSrc;

const PARTITION = "persist:distra-ytm-player";
const YTM_SEARCH_URL = "https://music.youtube.com/youtubei/v1/search";
const YTM_BROWSE_URL = "https://music.youtube.com/youtubei/v1/browse";
const YTM_NEXT_URL = "https://music.youtube.com/youtubei/v1/next";
const YTM_SONGS_PARAMS = "EgWKAQIIAWoMEAMQBBAJEAoQBRAV";
const YTM_VIDEOS_PARAMS = "EgWKAQIQAWoMEAMQBBAJEAoQBRAV";
const YTM_PLAYLISTS_PARAMS = "EgWKAQIoAWoMEAMQBBAJEAoQBRAV";

const YTM_CONTEXT = {
    client: {
        clientName: "WEB_REMIX",
        clientVersion: "1.20261201.01.00",
        hl: "en",
        gl: "US",
    },
};

const VARIANT_KEYWORDS = [
    "live",
    "cover",
    "remix",
    "acoustic",
    "instrumental",
    "karaoke",
    "sped up",
    "speed up",
    "slowed",
    "reverb",
    "nightcore",
    "8d",
    "mashup",
    "radio edit",
    "extended",
    "demo",
    "piano version",
    "lofi",
    "lo-fi",
    "chopped",
    "bass boosted",
    "acapella",
    "a cappella",
    "orchestral",
    "tribute",
    "parody",
];

const AD_BLOCK_PATTERNS = [
    "*://*.doubleclick.net/*",
    "*://*.googlesyndication.com/*",
    "*://*.googleadservices.com/*",
    "*://*.youtube.com/pagead/*",
    "*://*.youtube.com/api/stats/ads*",
    "*://*.youtube.com/ptracking*",
    "*://music.youtube.com/pagead/*",
    "*://music.youtube.com/api/stats/ads*",
    "*://music.youtube.com/ptracking*",
];

const AD_FILTER_SCRIPT = `(() => {
    const k = Symbol.for("Distra.YtmPlayerFilter");
    if (window[k]) return;
    window[k] = true;

    // Keep YouTube Music's MSE/SABR player actively fetching chunks & honoring seeks in a hidden window
    try {
        Object.defineProperty(document, "hidden", { get: () => false, configurable: true });
        Object.defineProperty(document, "visibilityState", { get: () => "visible", configurable: true });
    } catch {}

    const adFields = ["adPlacements", "playerAds", "adSlots"];
    const readText = Response.prototype.text;
    const readJson = Response.prototype.json;
    const isPlayer = url => typeof url === "string" && (
        url.includes("/youtubei/v1/player")
        || url.includes("/youtubei/v1/next")
        || url.includes("/youtubei/v1/navigation/resolve_url")
    );
    const strip = data => {
        if (!data || typeof data !== "object") return false;
        let changed = false;
        for (const f of adFields) {
            if (Object.prototype.hasOwnProperty.call(data, f)) {
                delete data[f];
                changed = true;
            }
        }
        const prefetched = data?.endpoint?.watchEndpoint?.unserializedPrefetchData?.playerResponse;
        if (prefetched && typeof prefetched === "object" && strip(prefetched)) {
            changed = true;
        }
        return changed;
    };
    Response.prototype.text = async function () {
        const text = await readText.call(this);
        if (!isPlayer(this.url)) return text;
        try {
            const d = JSON.parse(text);
            if (strip(d)) return JSON.stringify(d);
        } catch {}
        return text;
    };
    Response.prototype.json = async function () {
        const d = await readJson.call(this);
        if (isPlayer(this.url)) strip(d);
        return d;
    };
})();`;

const resolveCache = new Map<string, ResolvedTrack>();
const MAX_CACHE = 200;

interface YtmCandidate {
    videoId: string;
    title: string;
    artists: string[];
    album?: string;
    coverUrl?: string;
    durationSec: number | null;
    durationText?: string;
}

function normalize(str: string): string {
    return str
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/['’`]/g, "")
        .replace(/[^\p{L}\p{N}\s]/gu, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function stripFeaturedAndTags(str: string): string {
    return normalize(
        str
            .replace(/[\(\[](?:feat\.?|ft\.?|featuring|with)\s+[^\)\]]+[\)\]]/gi, " ")
            .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i, " ")
            .replace(/[\(\[](?:official\s+(?:audio|video|music\s+video|lyric\s+video)|lyrics?|hq|hd|audio|explicit|clean)[\)\]]/gi, " ")
    );
}

function diceSimilarity(a: string, b: string): number {
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;

    const bigrams = new Map<string, number>();
    for (let i = 0; i < a.length - 1; i++) {
        const g = a.slice(i, i + 2);
        bigrams.set(g, (bigrams.get(g) ?? 0) + 1);
    }

    let matches = 0;
    for (let i = 0; i < b.length - 1; i++) {
        const g = b.slice(i, i + 2);
        const count = bigrams.get(g) ?? 0;
        if (count > 0) {
            bigrams.set(g, count - 1);
            matches++;
        }
    }

    return (2 * matches) / (a.length - 1 + (b.length - 1));
}

function tokenOverlap(a: string, b: string): number {
    const ta = new Set(a.split(" ").filter(Boolean));
    const tb = new Set(b.split(" ").filter(Boolean));
    if (!ta.size || !tb.size) return 0;
    let common = 0;
    for (const t of ta) {
        if (tb.has(t)) common++;
    }
    return (2 * common) / (ta.size + tb.size);
}

function textSimilarity(a: string, b: string): number {
    const na = normalize(a);
    const nb = normalize(b);
    if (!na || !nb) return 0;
    if (na === nb) return 1;
    return Math.max(diceSimilarity(na, nb), tokenOverlap(na, nb));
}

function parseDurationToSec(text: string): number | null {
    const match = /^\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/.exec(text);
    if (!match) return null;
    if (match[3] != null) {
        return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
    }
    return Number(match[1]) * 60 + Number(match[2]);
}

function formatSec(sec: number | null): string | undefined {
    if (sec == null || !Number.isFinite(sec) || sec <= 0) return undefined;
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    return `${m}:${String(s).padStart(2, "0")}`;
}

function hasKeyword(text: string, kw: string): boolean {
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|\\b)${escaped}(?:\\b|$)`, "i").test(text);
}

function upgradeThumbUrl(url?: string): string | undefined {
    if (!url) return undefined;
    return url.replace(/=w\d+-h\d+/i, "=w544-h544");
}

function scoreCandidate(query: TrackQuery, cand: YtmCandidate): number {
    let score = 0;

    // 1. Title similarity (up to 40 pts)
    const fullSim = textSimilarity(query.title, cand.title);
    const baseSim = textSimilarity(stripFeaturedAndTags(query.title), stripFeaturedAndTags(cand.title));
    const bestTitleSim = Math.max(fullSim, baseSim * 0.96);
    score += bestTitleSim * 40;
    if (normalize(query.title) === normalize(cand.title)) score += 4;

    // 2. Artist matching (up to 25 pts, heavy penalty if primary artist misses)
    const qArtists = query.artists.map(normalize).filter(Boolean);
    const cArtists = cand.artists.map(normalize).filter(Boolean);
    const cAllArtistStr = cArtists.join(" ");
    const cTitleNorm = normalize(cand.title);

    if (qArtists.length > 0 && cArtists.length > 0) {
        const primaryQ = qArtists[0];
        let bestPrimary = 0;
        for (const ca of cArtists) {
            bestPrimary = Math.max(bestPrimary, textSimilarity(primaryQ, ca));
            if (ca.includes(primaryQ) || primaryQ.includes(ca)) bestPrimary = Math.max(bestPrimary, 0.92);
        }
        if (cTitleNorm.includes(primaryQ)) bestPrimary = Math.max(bestPrimary, 0.7);

        let matchedCount = 0;
        for (const qa of qArtists) {
            const hit = cArtists.some(ca => textSimilarity(qa, ca) >= 0.75 || ca.includes(qa) || qa.includes(ca))
                || cAllArtistStr.includes(qa)
                || cTitleNorm.includes(qa);
            if (hit) matchedCount++;
        }

        const artistCoverage = matchedCount / qArtists.length;
        score += bestPrimary * 17 + artistCoverage * 8;

        if (bestPrimary < 0.45 && artistCoverage < 0.5) {
            score -= 35;
        }
    }

    // 3. Duration accuracy (up to 25 pts)
    if (query.durationSec != null && query.durationSec > 0 && cand.durationSec != null && cand.durationSec > 0) {
        const diff = Math.abs(query.durationSec - cand.durationSec);
        if (diff <= 2) score += 25;
        else if (diff <= 5) score += 21;
        else if (diff <= 10) score += 12;
        else if (diff <= 20) score += 0;
        else if (diff <= 45) score -= 22;
        else score -= 45;
    }

    // 4. Album context (up to 10 pts)
    if (query.album && cand.album) {
        const albumSim = textSimilarity(query.album, cand.album);
        if (albumSim >= 0.85) score += 10;
        else if (albumSim >= 0.55) score += 5;
    }

    // 5. Variant guard
    const sourceContext = `${query.title} ${query.album ?? ""}`;
    const candContext = `${cand.title} ${cand.album ?? ""}`;
    for (const kw of VARIANT_KEYWORDS) {
        const inSource = hasKeyword(sourceContext, kw);
        const inCand = hasKeyword(candContext, kw);
        if (!inSource && inCand) {
            score -= 35;
        } else if (inSource && !inCand) {
            score -= 18;
        }
    }

    return Math.round(score * 10) / 10;
}

async function ytmPost(url: string, body: Record<string, any>): Promise<any> {
    const res = await net.fetch(url, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            Origin: "https://music.youtube.com",
        },
        body: JSON.stringify({ context: YTM_CONTEXT, ...body }),
    });
    if (!res.ok) return null;
    return res.json();
}

function collectRenderers(node: any, key: string, out: any[] = []): any[] {
    if (!node || typeof node !== "object") return out;
    if (Array.isArray(node)) {
        for (const item of node) collectRenderers(item, key, out);
        return out;
    }
    if (node[key]) {
        out.push(node[key]);
        return out;
    }
    for (const val of Object.values(node)) collectRenderers(val, key, out);
    return out;
}

function parseListItem(item: any): YtmCandidate | null {
    const videoId: string | undefined =
        item?.playlistItemData?.videoId
        ?? item?.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId;

    if (!videoId) return null;

    const flexCols: any[] = item?.flexColumns ?? [];
    const titleRuns: any[] = flexCols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [];
    const title = titleRuns.map(r => r?.text ?? "").join("").trim();
    if (!title) return null;

    const thumbs: any[] = item?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ?? [];
    const rawThumb: string | undefined = thumbs.length ? thumbs[thumbs.length - 1]?.url : undefined;
    const coverUrl = upgradeThumbUrl(rawThumb);

    const metaRuns: any[] = flexCols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [];
    const segments: { text: string; isArtist: boolean; isAlbum: boolean; }[][] = [[]];
    for (const run of metaRuns) {
        const text: string = run?.text ?? "";
        if (text.trim() === "•") {
            segments.push([]);
            continue;
        }
        const pageType: string = run?.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType ?? "";
        segments[segments.length - 1].push({
            text,
            isArtist: pageType === "MUSIC_PAGE_TYPE_ARTIST",
            isAlbum: pageType === "MUSIC_PAGE_TYPE_ALBUM",
        });
    }

    let durationSec: number | null = null;
    let album: string | undefined;
    const artists: string[] = [];

    for (const seg of segments) {
        const joined = seg.map(s => s.text).join("").trim();
        if (!joined) continue;

        const dur = parseDurationToSec(joined);
        if (dur !== null) {
            durationSec = dur;
            continue;
        }

        if (/^\d[\d.,]*[KMB]?\s*(?:plays|views)$/i.test(joined) || /^(?:song|video|single|ep)$/i.test(joined)) {
            continue;
        }

        if (seg.some(s => s.isAlbum)) {
            album = joined;
            continue;
        }

        if (seg.some(s => s.isArtist)) {
            for (const part of seg) {
                if (part.isArtist && part.text.trim()) artists.push(part.text.trim());
            }
            continue;
        }

        if (artists.length === 0) {
            for (const name of joined.split(/\s*(?:,|&|;)\s*/).filter(Boolean)) {
                artists.push(name);
            }
        } else if (!album) {
            album = joined;
        }
    }

    // Playlist browse items store album in flexCols[2] and duration in fixedColumns[0]
    if (!album && flexCols[2]) {
        const col2Text = (flexCols[2]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [])
            .map((r: any) => r?.text ?? "")
            .join("")
            .trim();
        if (col2Text && !/^\d[\d.,]*[KMB]?\s*(?:plays|views)$/i.test(col2Text)) {
            album = col2Text;
        }
    }

    if (durationSec === null) {
        const fixedRuns: any[] = item?.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text?.runs ?? [];
        const fixedText = fixedRuns.map(r => r?.text ?? "").join("").trim();
        const dur = parseDurationToSec(fixedText);
        if (dur !== null) durationSec = dur;
    }

    return {
        videoId,
        title,
        artists,
        album,
        coverUrl,
        durationSec,
        durationText: formatSec(durationSec),
    };
}

async function searchYouTubeMusic(queryStr: string, params: string): Promise<YtmCandidate[]> {
    const data = await ytmPost(YTM_SEARCH_URL, { query: queryStr, params });
    if (!data) return [];

    const rawItems = collectRenderers(data, "musicResponsiveListItemRenderer");
    const candidates: YtmCandidate[] = [];
    const seen = new Set<string>();

    for (const item of rawItems) {
        const parsed = parseListItem(item);
        if (!parsed || seen.has(parsed.videoId)) continue;
        seen.add(parsed.videoId);
        candidates.push(parsed);
    }

    return candidates;
}

export async function searchSongs(_: IpcMainInvokeEvent, queryStr: string, limit = 15): Promise<SearchSongResult[]> {
    const trimmed = queryStr.trim();
    if (!trimmed) return [];
    try {
        const songs = await searchYouTubeMusic(trimmed, YTM_SONGS_PARAMS);
        const results = songs.length >= 4 ? songs : [...songs, ...(await searchYouTubeMusic(trimmed, YTM_VIDEOS_PARAMS))];
        const seen = new Set<string>();
        const out: SearchSongResult[] = [];
        for (const item of results) {
            if (seen.has(item.videoId)) continue;
            seen.add(item.videoId);
            out.push({
                videoId: item.videoId,
                title: item.title,
                artist: item.artists.join(", ") || "Unknown Artist",
                artists: item.artists,
                album: item.album,
                coverUrl: item.coverUrl,
                durationSec: item.durationSec,
                durationText: item.durationText,
            });
            if (out.length >= limit) break;
        }
        return out;
    } catch {
        return [];
    }
}

export async function searchPlaylists(_: IpcMainInvokeEvent, queryStr: string, limit = 12): Promise<SearchPlaylistResult[]> {
    const trimmed = queryStr.trim();
    if (!trimmed) return [];
    try {
        const data = await ytmPost(YTM_SEARCH_URL, { query: trimmed, params: YTM_PLAYLISTS_PARAMS });
        if (!data) return [];
        const rawItems = collectRenderers(data, "musicResponsiveListItemRenderer");
        const seen = new Set<string>();
        const out: SearchPlaylistResult[] = [];
        for (const item of rawItems) {
            const browseId: string | undefined = item?.navigationEndpoint?.browseEndpoint?.browseId;
            if (!browseId || seen.has(browseId)) continue;
            seen.add(browseId);

            const flexCols: any[] = item?.flexColumns ?? [];
            const title = (flexCols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [])
                .map((r: any) => r?.text ?? "").join("").trim();
            const subtitle = (flexCols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [])
                .map((r: any) => r?.text ?? "").join("").trim();
            if (!title) continue;

            const thumbs: any[] = item?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ?? [];
            const rawThumb: string | undefined = thumbs.length ? thumbs[thumbs.length - 1]?.url : undefined;

            out.push({
                browseId,
                title,
                subtitle,
                coverUrl: upgradeThumbUrl(rawThumb),
            });
            if (out.length >= limit) break;
        }
        return out;
    } catch {
        return [];
    }
}

export async function getPlaylistTracks(_: IpcMainInvokeEvent, browseIdOrListId: string, limit = 80): Promise<{ title: string; tracks: SearchSongResult[]; }> {
    try {
        const browseId = browseIdOrListId.startsWith("VL") ? browseIdOrListId : `VL${browseIdOrListId}`;
        const data = await ytmPost(YTM_BROWSE_URL, { browseId });
        if (!data) return { title: "Playlist", tracks: [] };

        const header =
            data?.header?.musicDetailHeaderRenderer
            ?? data?.header?.musicEditablePlaylistDetailHeaderRenderer?.header?.musicDetailHeaderRenderer
            ?? data?.contents?.twoColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents?.[0]?.musicResponsiveHeaderRenderer;
        const playlistTitle = (header?.title?.runs ?? []).map((r: any) => r?.text ?? "").join("").trim() || "Playlist";

        const rawItems = collectRenderers(data, "musicResponsiveListItemRenderer");
        const seen = new Set<string>();
        const tracks: SearchSongResult[] = [];
        for (const item of rawItems) {
            const parsed = parseListItem(item);
            if (!parsed || seen.has(parsed.videoId)) continue;
            seen.add(parsed.videoId);
            tracks.push({
                videoId: parsed.videoId,
                title: parsed.title,
                artist: parsed.artists.join(", ") || "Unknown Artist",
                artists: parsed.artists,
                album: parsed.album,
                coverUrl: parsed.coverUrl,
                durationSec: parsed.durationSec,
                durationText: parsed.durationText,
            });
            if (tracks.length >= limit) break;
        }
        return { title: playlistTitle, tracks };
    } catch {
        return { title: "Playlist", tracks: [] };
    }
}

export async function getTrackByVideoId(_: IpcMainInvokeEvent, videoId: string): Promise<SearchSongResult | null> {
    try {
        const data = await ytmPost(YTM_NEXT_URL, { videoId });
        const panelItems = collectRenderers(data, "playlistPanelVideoRenderer");
        const match = panelItems.find(it => it?.videoId === videoId) ?? panelItems[0];
        if (match) {
            const title = (match?.title?.runs ?? []).map((r: any) => r?.text ?? "").join("").trim();
            const longByline = (match?.longBylineText?.runs ?? []).map((r: any) => r?.text ?? "").join("").trim();
            const artist = longByline.split("•")[0]?.trim() || "YouTube Music";
            const lengthText = (match?.lengthText?.runs ?? []).map((r: any) => r?.text ?? "").join("").trim();
            const durationSec = parseDurationToSec(lengthText);
            const thumbs: any[] = match?.thumbnail?.thumbnails ?? [];
            const coverUrl = upgradeThumbUrl(thumbs[thumbs.length - 1]?.url);
            if (title) {
                return {
                    videoId,
                    title,
                    artist,
                    artists: [artist],
                    coverUrl,
                    durationSec,
                    durationText: formatSec(durationSec),
                };
            }
        }
    } catch { }

    try {
        const res = await net.fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`);
        if (res.ok) {
            const json = await res.json();
            return {
                videoId,
                title: json.title || videoId,
                artist: json.author_name || "YouTube Music",
                artists: [json.author_name || "YouTube Music"],
                coverUrl: json.thumbnail_url,
                durationSec: null,
            };
        }
    } catch { }

    return null;
}

async function enrichFromDeezer(query: TrackQuery): Promise<void> {
    if (query.durationSec != null && query.album) return;
    const primaryArtist = query.artists[0] ?? "";
    if (!query.title) return;
    try {
        const q = primaryArtist
            ? `artist:"${primaryArtist}" track:"${stripFeaturedAndTags(query.title) || query.title}"`
            : query.title;
        const res = await net.fetch(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=5`, {
            headers: { "User-Agent": "Distra/1.0" },
        });
        if (!res.ok) return;
        const json = await res.json();
        const tracks: any[] = json?.data ?? [];
        for (const t of tracks) {
            const tSim = textSimilarity(query.title, t?.title ?? "");
            const aSim = primaryArtist ? textSimilarity(primaryArtist, t?.artist?.name ?? "") : 1;
            if (tSim >= 0.7 && aSim >= 0.7) {
                if (query.durationSec == null && typeof t.duration === "number" && t.duration > 0) {
                    query.durationSec = t.duration;
                }
                if (!query.album && t.album?.title) {
                    query.album = t.album.title;
                }
                break;
            }
        }
    } catch { }
}

export async function resolveTrack(_: IpcMainInvokeEvent, query: TrackQuery): Promise<{ ok: true; track: ResolvedTrack; } | { ok: false; error: string; }> {
    const cacheKey = query.spotifyTrackId
        ? `sp:${query.spotifyTrackId}`
        : `${normalize(query.artists.join(" "))}|${normalize(query.title)}|${query.durationSec ?? ""}`;

    const cached = resolveCache.get(cacheKey);
    if (cached) return { ok: true, track: cached };

    try {
        const enriched: TrackQuery = { ...query, artists: [...query.artists] };
        await enrichFromDeezer(enriched);

        const primaryArtist = enriched.artists[0] ?? "";
        const cleanTitle = stripFeaturedAndTags(enriched.title) || enriched.title;
        const baseQuery = `${primaryArtist} ${enriched.title}`.trim();
        const cleanQuery = `${primaryArtist} ${cleanTitle}`.trim();

        type ScoredMatch = { cand: YtmCandidate; score: number; source: "ytmusic-songs" | "ytmusic-videos"; };
        let best: ScoredMatch | null = null;

        const pickBetter = (current: ScoredMatch | null, cands: YtmCandidate[], source: "ytmusic-songs" | "ytmusic-videos"): ScoredMatch | null => {
            let winner = current;
            for (const cand of cands) {
                const s = scoreCandidate(enriched, cand) + (source === "ytmusic-songs" ? 4 : 0);
                if (!winner || s > winner.score) {
                    winner = { cand, score: s, source };
                }
            }
            return winner;
        };

        const songCands = await searchYouTubeMusic(baseQuery, YTM_SONGS_PARAMS);
        best = pickBetter(best, songCands, "ytmusic-songs");

        if (!best || best.score < 78) {
            const refineQuery = enriched.album
                ? `${primaryArtist} ${cleanTitle} ${enriched.album}`.trim()
                : cleanQuery !== baseQuery ? cleanQuery : "";
            if (refineQuery) {
                const moreSongs = await searchYouTubeMusic(refineQuery, YTM_SONGS_PARAMS);
                best = pickBetter(best, moreSongs, "ytmusic-songs");
            }
        }

        if (!best || best.score < 55) {
            const videoCands = await searchYouTubeMusic(baseQuery, YTM_VIDEOS_PARAMS);
            best = pickBetter(best, videoCands, "ytmusic-videos");
        }

        if (!best || best.score < 32) {
            return { ok: false, error: `No confident YouTube match found for "${query.title}"` };
        }

        const resolved: ResolvedTrack = {
            videoId: best.cand.videoId,
            title: best.cand.title,
            artist: best.cand.artists.join(", ") || primaryArtist,
            artists: best.cand.artists.length ? best.cand.artists : (primaryArtist ? [primaryArtist] : []),
            album: best.cand.album,
            coverUrl: best.cand.coverUrl,
            durationSec: best.cand.durationSec,
            score: Math.min(100, Math.max(0, Math.round(best.score))),
            matchSource: best.source,
        };

        if (resolveCache.size >= MAX_CACHE) {
            const firstKey = resolveCache.keys().next().value;
            if (firstKey) resolveCache.delete(firstKey);
        }
        resolveCache.set(cacheKey, resolved);

        return { ok: true, track: resolved };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}

// ===== Hidden Chromium YouTube Music Player (persistent session, ad-stripped, visibility-unlocked) =====

let playerWin: BrowserWindow | null = null;
let sessionReady = false;
let currentVideoId: string | null = null;
let currentVolume = 0.7;

async function ensureSessionReady() {
    if (sessionReady) return;
    sessionReady = true;

    const ses = session.fromPartition(PARTITION);
    ses.webRequest.onBeforeRequest({ urls: AD_BLOCK_PATTERNS }, (_, callback) => {
        callback({ cancel: true });
    });

    try {
        const extDir = join(EXTENSION_CACHE_DIR, "DistraYtmPlayerFilter");
        const manifest = {
            manifest_version: 3,
            name: "Distra YouTube Music Helper",
            version: "1.0.0",
            content_scripts: [{
                matches: ["https://music.youtube.com/*", "https://www.youtube.com/*"],
                js: ["filter.js"],
                run_at: "document_start",
                all_frames: true,
                world: "MAIN",
            }],
        };
        await mkdir(extDir, { recursive: true });
        await writeFile(join(extDir, "manifest.json"), JSON.stringify(manifest));
        await writeFile(join(extDir, "filter.js"), AD_FILTER_SCRIPT);
        if ((ses as any).extensions?.loadExtension) {
            await (ses as any).extensions.loadExtension(extDir, { allowFileAccess: false });
        } else {
            await ses.loadExtension(extDir, { allowFileAccess: false });
        }
    } catch (err) {
        console.error("[YouTubeMusic] Failed to load player helper extension:", err);
    }
}

async function ensurePlayerWindow(): Promise<BrowserWindow> {
    if (playerWin && !playerWin.isDestroyed()) return playerWin;

    await app.whenReady();
    await ensureSessionReady();

    playerWin = new BrowserWindow({
        show: false,
        width: 480,
        height: 320,
        webPreferences: {
            partition: PARTITION,
            contextIsolation: true,
            sandbox: true,
            backgroundThrottling: false,
        },
    });

    playerWin.webContents.setAudioMuted(false);
    playerWin.on("closed", () => {
        playerWin = null;
        currentVideoId = null;
    });

    return playerWin;
}

const CONTROLLER_LOOP_SCRIPT = (startEpochMs: number | null, durationHintSec: number | null, volume: number) => `(() => {
    window.__distraStartMs = ${JSON.stringify(startEpochMs)};
    window.__distraDurHint = ${JSON.stringify(durationHintSec)};
    window.__distraVolume = ${JSON.stringify(volume)};
    window.__distraPaused = false;
    window.__distraEnded = false;
    window.__distraSeekGraceUntil = 0;
    window.__distraSyncedCount = window.__distraStartMs == null ? 3 : 0;
    window.__distraInitAt = Date.now();
    window.__distraLastSeekAt = 0;

    const getPlayer = () => document.getElementById("movie_player");

    const enforceVolume = (v, holdMute) => {
        if (!v) return;
        const targetVol = Math.max(0, Math.min(1, window.__distraVolume));
        const targetPct = Math.round(targetVol * 100);
        const shouldMute = !!holdMute || targetVol <= 0;

        const mp = getPlayer();
        if (mp) {
            try {
                if (typeof mp.getVolume === "function" && typeof mp.setVolume === "function") {
                    if (Math.abs(mp.getVolume() - targetPct) >= 1) mp.setVolume(targetPct);
                }
                if (shouldMute && typeof mp.isMuted === "function" && !mp.isMuted() && typeof mp.mute === "function") {
                    mp.mute();
                } else if (!shouldMute && typeof mp.isMuted === "function" && mp.isMuted() && typeof mp.unMute === "function") {
                    mp.unMute();
                }
            } catch {}
        }

        if (v.muted !== shouldMute) v.muted = shouldMute;
        if (Math.abs(v.volume - targetVol) > 0.005) v.volume = targetVol;
    };

    window.__distraEnforceVolume = () => {
        const v = document.querySelector("video");
        const needsInitialLock = window.__distraStartMs != null && window.__distraSyncedCount < 2;
        const holdMute = needsInitialLock && (Date.now() - window.__distraInitAt <= 5000);
        enforceVolume(v, holdMute);
    };

    const bindVideoGuard = v => {
        if (!v || v.__distraVolGuarded) return;
        v.__distraVolGuarded = true;
        v.addEventListener("volumechange", () => {
            window.__distraEnforceVolume?.();
        });
    };

    const doSeek = (v, sec) => {
        const mp = getPlayer();
        if (mp && typeof mp.seekTo === "function") {
            try { mp.seekTo(sec, true); return; } catch {}
        }
        if (v && Math.abs(v.currentTime - sec) > 1.2) {
            try { v.currentTime = sec; } catch {}
        }
    };

    const getTargetSec = v => {
        if (window.__distraStartMs == null) return 0;
        const elapsed = Math.max(0, (Date.now() - window.__distraStartMs) / 1000);
        const dur = (v && isFinite(v.duration) && v.duration > 0) ? v.duration : (window.__distraDurHint || 0);
        return dur > 1 ? Math.min(elapsed, Math.max(0, dur - 0.5)) : elapsed;
    };

    const tick = () => {
        const v = document.querySelector("video");
        if (!v) return;
        bindVideoGuard(v);

        const player = document.querySelector(".html5-video-player");
        const adShowing = !!(player && player.classList.contains("ad-showing"));
        if (adShowing) {
            enforceVolume(v, true);
            const skip = document.querySelector(".ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern");
            if (skip) skip.click();
            if (isFinite(v.duration) && v.duration > 0 && v.currentTime < v.duration - 0.5) {
                try { v.currentTime = v.duration - 0.1; } catch {}
            }
            return;
        }

        // Prevent YT Music from autoplaying an unrelated "Up Next" video at track end
        if (Date.now() >= (window.__distraSeekGraceUntil || 0) && isFinite(v.duration) && v.duration > 2 && v.currentTime >= v.duration - 0.45) {
            window.__distraEnded = true;
            if (!v.paused) v.pause();
            return;
        }
        window.__distraEnded = false;

        if (window.__distraPaused) {
            if (!v.paused) v.pause();
            return;
        }

        const mp = getPlayer();
        const mpState = mp && typeof mp.getPlayerState === "function" ? mp.getPlayerState() : -1;

        if (v.paused && v.readyState >= 2) {
            if (mp && typeof mp.playVideo === "function") {
                try { mp.playVideo(); } catch {}
            }
            v.play().catch(() => {});
        }

        // Initial timestamp lock for Listen Along
        const needsInitialLock = window.__distraStartMs != null && window.__distraSyncedCount < 2;
        if (needsInitialLock && isFinite(v.duration) && v.duration > 1 && v.readyState >= 1) {
            const target = getTargetSec(v);
            const delta = Math.abs(v.currentTime - target);
            if (delta > 1.8) {
                window.__distraSyncedCount = 0;
                if (Date.now() - window.__distraLastSeekAt >= 800) {
                    window.__distraLastSeekAt = Date.now();
                    doSeek(v, target);
                }
            } else if (!v.paused && (mpState === 1 || v.readyState >= 3)) {
                window.__distraSyncedCount++;
            }
        }

        const timedOutMute = Date.now() - window.__distraInitAt > 5000;
        const holdMute = needsInitialLock && !timedOutMute;
        enforceVolume(v, holdMute);
    };

    if (window.__distraTimer) clearInterval(window.__distraTimer);
    window.__distraTimer = setInterval(tick, 250);
    tick();
})();`;

export async function loadAndPlay(
    _: IpcMainInvokeEvent,
    videoId: string,
    startEpochMs: number | null,
    durationHintSec: number | null,
    volume: number
): Promise<{ ok: true; } | { ok: false; error: string; }> {
    try {
        currentVolume = Math.max(0, Math.min(1, volume));
        const win = await ensurePlayerWindow();
        currentVideoId = videoId;

        // Mute window audio while loading the page so YouTube Music never blasts a 100ms 100%-volume spike on load
        win.webContents.setAudioMuted(true);

        const initialOffset = startEpochMs != null
            ? Math.max(0, Math.floor((Date.now() - startEpochMs) / 1000) + 2)
            : 0;
        const clampedOffset = durationHintSec && durationHintSec > 3
            ? Math.min(initialOffset, Math.max(0, Math.floor(durationHintSec) - 2))
            : initialOffset;

        const url = `https://music.youtube.com/watch?v=${encodeURIComponent(videoId)}${clampedOffset > 1 ? `&t=${clampedOffset}` : ""}`;
        await win.loadURL(url);

        if (win.isDestroyed() || currentVideoId !== videoId) return { ok: true };
        await win.webContents.executeJavaScript(CONTROLLER_LOOP_SCRIPT(startEpochMs, durationHintSec, currentVolume), true);
        if (!win.isDestroyed() && currentVideoId === videoId) {
            win.webContents.setAudioMuted(false);
        }
        return { ok: true };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}

export async function seekPlayer(_: IpcMainInvokeEvent, targetSec: number, newStartEpochMs?: number | null): Promise<void> {
    if (!playerWin || playerWin.isDestroyed()) return;
    const sec = Math.max(0, targetSec);
    await playerWin.webContents.executeJavaScript(`(() => {
        if (${JSON.stringify(newStartEpochMs !== undefined)}) {
            window.__distraStartMs = ${JSON.stringify(newStartEpochMs ?? null)};
        }
        window.__distraSyncedCount = 2;
        window.__distraEnded = false;
        window.__distraSeekGraceUntil = Date.now() + 1800;
        const v = document.querySelector("video");
        const mp = document.getElementById("movie_player");
        const clamped = (v && isFinite(v.duration) && v.duration > 1)
            ? Math.max(0, Math.min(v.duration - 0.5, ${JSON.stringify(sec)}))
            : ${JSON.stringify(sec)};
        if (mp && typeof mp.seekTo === "function") {
            try { mp.seekTo(clamped, true); } catch {}
        } else if (v && Math.abs(v.currentTime - clamped) > 1.0) {
            try { v.currentTime = clamped; } catch {}
        }
        if (!window.__distraPaused && v && v.paused) {
            if (mp && typeof mp.playVideo === "function") { try { mp.playVideo(); } catch {} }
            v.play().catch(() => {});
        }
    })();`, true).catch(() => { });
}

export async function setPlayerPaused(_: IpcMainInvokeEvent, paused: boolean): Promise<void> {
    if (!playerWin || playerWin.isDestroyed()) return;
    await playerWin.webContents.executeJavaScript(`(() => {
        window.__distraPaused = ${JSON.stringify(paused)};
        const v = document.querySelector("video");
        const mp = document.getElementById("movie_player");
        if (${JSON.stringify(paused)}) {
            if (mp && typeof mp.pauseVideo === "function") { try { mp.pauseVideo(); } catch {} }
            if (v) v.pause();
        } else {
            if (mp && typeof mp.playVideo === "function") { try { mp.playVideo(); } catch {} }
            if (v) v.play().catch(() => {});
        }
    })();`, true).catch(() => { });
}

export async function setPlayerVolume(_: IpcMainInvokeEvent, volume: number): Promise<void> {
    currentVolume = Math.max(0, Math.min(1, volume));
    if (!playerWin || playerWin.isDestroyed()) return;
    await playerWin.webContents.executeJavaScript(`(() => {
        window.__distraVolume = ${JSON.stringify(currentVolume)};
        if (typeof window.__distraEnforceVolume === "function") {
            window.__distraEnforceVolume();
        } else {
            const v = document.querySelector("video");
            const mp = document.getElementById("movie_player");
            const pct = Math.round(${JSON.stringify(currentVolume)} * 100);
            if (mp && typeof mp.setVolume === "function") { try { mp.setVolume(pct); } catch {} }
            if (v) {
                v.muted = ${JSON.stringify(currentVolume <= 0)};
                v.volume = ${JSON.stringify(currentVolume)};
            }
        }
    })();`, true).catch(() => { });
}

export async function getPlayerState(_: IpcMainInvokeEvent): Promise<PlayerPlaybackState> {
    if (!playerWin || playerWin.isDestroyed()) {
        return { ready: false, videoId: null, currentTime: 0, duration: 0, paused: true, ended: false, adPlaying: false };
    }
    try {
        const res = await playerWin.webContents.executeJavaScript(`(() => {
            const v = document.querySelector("video");
            const p = document.querySelector(".html5-video-player");
            const mp = document.getElementById("movie_player");
            if (!v) return { ready: false, currentTime: 0, duration: 0, paused: true, ended: false, adPlaying: false };
            const mpTime = mp && typeof mp.getCurrentTime === "function" ? mp.getCurrentTime() : NaN;
            const mpDur = mp && typeof mp.getDuration === "function" ? mp.getDuration() : NaN;
            const currentTime = isFinite(v.currentTime) ? v.currentTime : (isFinite(mpTime) ? mpTime : 0);
            const duration = isFinite(v.duration) && v.duration > 0 ? v.duration : (isFinite(mpDur) && mpDur > 0 ? mpDur : 0);
            const synced = window.__distraStartMs == null || window.__distraSyncedCount >= 2 || (Date.now() - (window.__distraInitAt || 0) > 5000);
            return {
                ready: synced && v.readyState >= 2 && duration > 0,
                currentTime,
                duration,
                paused: !!v.paused,
                ended: !!window.__distraEnded || (duration > 2 && currentTime >= duration - 0.5),
                adPlaying: !!(p && p.classList.contains("ad-showing")),
            };
        })();`, false);
        return { ...res, videoId: currentVideoId };
    } catch {
        return { ready: false, videoId: currentVideoId, currentTime: 0, duration: 0, paused: true, ended: false, adPlaying: false };
    }
}

export async function stopPlayer(_: IpcMainInvokeEvent): Promise<void> {
    currentVideoId = null;
    if (playerWin && !playerWin.isDestroyed()) {
        playerWin.destroy();
    }
    playerWin = null;
}

export async function openTrackExternal(_: IpcMainInvokeEvent, videoId: string): Promise<void> {
    await shell.openExternal(`https://music.youtube.com/watch?v=${encodeURIComponent(videoId)}`);
}

app.on("before-quit", () => {
    if (playerWin && !playerWin.isDestroyed()) {
        playerWin.destroy();
        playerWin = null;
    }
});
