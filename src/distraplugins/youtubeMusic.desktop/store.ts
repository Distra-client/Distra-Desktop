/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { isPluginEnabled } from "@api/PluginManager";
import { registerExternalController, SpotifyStore, unregisterExternalController } from "@equicordplugins/musicControls/spotify/SpotifyStore";
import { Logger } from "@utils/Logger";
import { PluginNative } from "@utils/types";
import { Activity, ActivityAssets } from "@vencord/discord-types";
import { ActivityFlags, ActivityStatusDisplayType, ActivityType } from "@vencord/discord-types/enums";
import { ApplicationAssetUtils, FluxDispatcher, PresenceStore, React, showToast, UserStore } from "@webpack/common";

import { settings } from "./settings";
import type {
    ActiveTrackInfo,
    PlaybackMode,
    PlayerStatus,
    QueueTrack,
    RepeatMode,
    ResolvedTrack,
    SearchPlaylistResult,
    SearchSongResult,
} from "./types";

const logger = new Logger("YouTubeMusic");

function getNative() {
    return VencordNative.pluginHelpers.YouTubeMusic as PluginNative<typeof import("./native")>;
}

export const VIRTUAL_DEVICE_ID = "distra-ytm-player";
const RPC_SOCKET_ID = "DistraYouTubeMusic";
const RPC_APP_ID = "1108588077900898414";
const FAVORITES_KEY = "DistraYouTubeMusic_Favorites";
const HOST_MISSING_GRACE_MS = 12000;
const SEEK_COOLDOWN_MS = 3500;

interface StoredFavorites {
    songs: SearchSongResult[];
    playlists: SearchPlaylistResult[];
}

export interface YtmState {
    mode: PlaybackMode;
    status: PlayerStatus;
    error: string | null;

    // Active track (both solo & listen-along)
    currentTrack: QueueTrack | null;
    positionSec: number;
    durationSec: number;
    volume: number;
    muted: boolean;
    locallyPaused: boolean;

    // Solo queue state
    queue: QueueTrack[];
    history: QueueTrack[];
    repeat: RepeatMode;
    shuffle: boolean;

    // Listen Along state
    hostUserId: string | null;
    hostName: string | null;
    hostAvatarUrl: string | null;
    hostTrack: ActiveTrackInfo | null;
    resolved: ResolvedTrack | null;

    // Favorites
    favoriteSongs: SearchSongResult[];
    favoritePlaylists: SearchPlaylistResult[];
}

const initialState = (): YtmState => ({
    mode: "idle",
    status: "idle",
    error: null,
    currentTrack: null,
    positionSec: 0,
    durationSec: 0,
    volume: 0.7,
    muted: false,
    locallyPaused: false,
    queue: [],
    history: [],
    repeat: "off",
    shuffle: false,
    hostUserId: null,
    hostName: null,
    hostAvatarUrl: null,
    hostTrack: null,
    resolved: null,
    favoriteSongs: [],
    favoritePlaylists: [],
});

let state: YtmState = initialState();
const listeners = new Set<() => void>();
const assetCache = new Map<string, string>();

let sessionGen = 0;
let queueIdSeq = 1;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let missingGraceTimer: ReturnType<typeof setTimeout> | null = null;
let lastSeekAt = 0;
let manualSeekActive = false;
let autoAdvancing = false;
let subscribed = false;
let lastMcKey = "";
let lastMcPlaying: boolean | null = null;
let lastMcPosSyncAt = 0;
let unshuffledQueueIds: string[] | null = null;

function fisherYatesShuffle<T>(arr: T[]): T[] {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
}

function emit() {
    for (const fn of listeners) fn();
}

function setState(patch: Partial<YtmState>) {
    state = { ...state, ...patch };
    emit();
}

export function getYtmState(): YtmState {
    return state;
}

export function subscribeYtm(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

export function useYtmState(): YtmState {
    return React.useSyncExternalStore(subscribeYtm, getYtmState, getYtmState);
}

function effectiveVolume(): number {
    return state.muted ? 0 : state.volume;
}

function ensureDefaultVolume(): number {
    if (state.mode !== "idle") return state.volume;
    return (settings.store.defaultVolume ?? 70) / 100;
}

function songToQueueTrack(song: SearchSongResult): QueueTrack {
    return {
        id: `q-${queueIdSeq++}`,
        videoId: song.videoId,
        title: song.title,
        artist: song.artist,
        artists: song.artists.length ? song.artists : (song.artist ? [song.artist] : []),
        album: song.album,
        coverUrl: song.coverUrl,
        durationSec: song.durationSec,
        sourceName: "YouTube Music",
    };
}

// ===== Presence / Timestamp Helpers =====

function parseTimestampMs(val: unknown): number | null {
    if (val == null || val === "") return null;
    const n = typeof val === "number" ? val : Number(val);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n < 1e12 ? n * 1000 : n;
}

export function isListeningActivity(activity: Activity | null | undefined): activity is Activity {
    if (!activity) return false;
    return activity.type === ActivityType.LISTENING && typeof activity.details === "string" && activity.details.trim().length > 0;
}

export function getListeningActivity(userId: string): Activity | null {
    const activities = PresenceStore.getActivities(userId);
    if (!activities?.length) return null;

    const spotify = activities.find(a => isListeningActivity(a) && (a.name === "Spotify" || a.id === "spotify:1"));
    if (spotify) return spotify;

    return activities.find(isListeningActivity) ?? null;
}

function parseCoverUrl(activity: Activity): string | undefined {
    const raw = activity.assets?.large_image;
    if (!raw) return undefined;
    if (raw.startsWith("spotify:")) return `https://i.scdn.co/image/${raw.slice("spotify:".length)}`;
    if (raw.startsWith("mp:external/")) return `https://media.discordapp.net/external/${raw.slice("mp:external/".length)}`;
    if (raw.startsWith("https://") || raw.startsWith("http://")) return raw;
    if (activity.application_id) return `https://cdn.discordapp.com/app-assets/${activity.application_id}/${raw}.png`;
    return undefined;
}

function parseArtists(activity: Activity): string[] {
    const rawState = (activity.state ?? "").trim();
    if (!rawState) return [];

    const cleaned = rawState.replace(/^by\s+/i, "").trim();
    const isSpotify = activity.name === "Spotify" || activity.id === "spotify:1";

    if (isSpotify || cleaned.includes("; ")) {
        return cleaned.split("; ").map(s => s.trim()).filter(Boolean);
    }
    if (cleaned.includes(" • ")) {
        return cleaned.split(" • ").map(s => s.trim()).filter(Boolean);
    }
    if (cleaned.includes(", ") && !/^[^,]+,\s*the\b/i.test(cleaned)) {
        return cleaned.split(", ").map(s => s.trim()).filter(Boolean);
    }
    return [cleaned];
}

export function activityToTrackInfo(activity: Activity): ActiveTrackInfo | null {
    if (!isListeningActivity(activity)) return null;

    const title = activity.details!.trim();
    const artists = parseArtists(activity);
    const artist = artists.join(", ");
    const album = activity.assets?.large_text?.trim() || undefined;
    const startMs = parseTimestampMs(activity.timestamps?.start);
    const endMs = parseTimestampMs(activity.timestamps?.end);
    const durationMs = startMs != null && endMs != null && endMs > startMs ? endMs - startMs : null;
    const spotifyTrackId = typeof activity.sync_id === "string" && activity.sync_id.length > 0 ? activity.sync_id : null;
    const sourceName = activity.name || "Music";

    const key = spotifyTrackId
        ? `sp:${spotifyTrackId}`
        : `${sourceName.toLowerCase()}|${title.toLowerCase()}|${artist.toLowerCase()}`;

    return {
        key,
        title,
        artist,
        artists,
        album,
        coverUrl: parseCoverUrl(activity),
        startMs,
        endMs,
        durationMs,
        spotifyTrackId,
        sourceName,
    };
}

function getExpectedElapsedSec(track: ActiveTrackInfo, resolvedDurationSec?: number | null): number {
    if (track.startMs == null) return 0;
    const elapsed = Math.max(0, (Date.now() - track.startMs) / 1000);
    const cap = track.durationMs != null
        ? track.durationMs / 1000
        : (resolvedDurationSec ?? 0);
    if (cap > 1) return Math.min(elapsed, Math.max(0, cap - 1));
    return elapsed;
}

function getHostDisplayInfo(userId: string) {
    const user = UserStore.getUser(userId);
    const name = (user as any)?.globalName || user?.username || "User";
    const avatarUrl = typeof user?.getAvatarURL === "function" ? user.getAvatarURL(undefined, 32, false) : null;
    return { name, avatarUrl };
}

// ===== MusicControls + SpotifyLyrics Bridge =====

function pushMusicControlsState(force = false) {
    if (!isPluginEnabled("MusicControls")) return;
    if (state.mode === "idle" || !state.currentTrack) return;

    const track = state.currentTrack;
    const durationSec = state.durationSec > 0 ? state.durationSec : (track.durationSec ?? 0);
    const trackId = track.spotifyTrackId || `ytm:${track.videoId}`;
    const isPlaying = !state.locallyPaused && state.status === "playing";
    const posMs = Math.max(0, Math.round(state.positionSec * 1000));

    if (!force && lastMcKey === trackId && lastMcPlaying === isPlaying) {
        const mcPosMs = SpotifyStore.position ?? 0;
        if (Math.abs(mcPosMs - posMs) < 1500 && Date.now() - lastMcPosSyncAt < 10000) {
            return;
        }
    }

    lastMcKey = trackId;
    lastMcPlaying = isPlaying;
    lastMcPosSyncAt = Date.now();

    const artistList = track.artists.length ? track.artists : [track.artist || track.sourceName];
    const albumLabel = track.album || (state.mode === "listen-along" && state.hostName ? `Listening with ${state.hostName}` : "YouTube Music");

    FluxDispatcher.dispatch({
        type: "SPOTIFY_PLAYER_STATE",
        accountId: VIRTUAL_DEVICE_ID,
        track: {
            id: trackId,
            name: track.title,
            duration: Math.max(1000, Math.round(durationSec * 1000)),
            isLocal: false,
            album: {
                id: "",
                name: albumLabel,
                image: {
                    height: 300,
                    width: 300,
                    url: track.coverUrl || "",
                },
            },
            artists: artistList.map(name => ({
                id: "",
                href: "",
                name,
                type: "artist",
                uri: "",
            })),
        },
        device: {
            id: VIRTUAL_DEVICE_ID,
            is_active: true,
        },
        isPlaying,
        volumePercent: Math.round(effectiveVolume() * 100),
        position: posMs,
        actual_repeat: state.mode === "solo" ? state.repeat : "off",
        shuffle: state.mode === "solo" ? state.shuffle : false,
    });
}

function clearMusicControlsState() {
    lastMcKey = "";
    lastMcPlaying = null;
    if (!isPluginEnabled("MusicControls")) return;
    if (SpotifyStore.device?.id !== VIRTUAL_DEVICE_ID) return;

    FluxDispatcher.dispatch({
        type: "SPOTIFY_PLAYER_STATE",
        accountId: VIRTUAL_DEVICE_ID,
        track: null,
        device: null,
        isPlaying: false,
        volumePercent: Math.round(effectiveVolume() * 100),
        position: 0,
        actual_repeat: "off",
        shuffle: false,
    });
}

export function registerMusicControlsBridge() {
    registerExternalController(VIRTUAL_DEVICE_ID, {
        setPlaying: async (playing: boolean) => {
            if (state.mode === "idle") return;
            if (playing && state.locallyPaused) await togglePause();
            else if (!playing && !state.locallyPaused) await togglePause();
        },
        setVolume: async (percent: number) => {
            await setVolume(percent / 100);
        },
        seek: async (ms: number) => {
            await seekTo(ms / 1000);
        },
        setRepeat: (repeat: RepeatMode) => {
            if (state.mode !== "solo") return;
            setState({ repeat });
            pushMusicControlsState(true);
        },
        setShuffle: (shuffle: boolean) => {
            if (state.mode !== "solo") return;
            let nextQueue = state.queue;
            if (shuffle && !state.shuffle) {
                unshuffledQueueIds = state.queue.map(q => q.id);
                nextQueue = fisherYatesShuffle(state.queue);
            } else if (!shuffle && state.shuffle && unshuffledQueueIds) {
                const order = new Map(unshuffledQueueIds.map((id, idx) => [id, idx]));
                nextQueue = [...state.queue].sort((a, b) => (order.get(a.id) ?? 999999) - (order.get(b.id) ?? 999999));
                unshuffledQueueIds = null;
            }
            setState({ shuffle, queue: nextQueue });
            pushMusicControlsState(true);
        },
        prev: async () => {
            if (state.mode === "listen-along") await resyncNow();
            else await playPrev();
        },
        next: async () => {
            if (state.mode === "listen-along") await resyncNow();
            else await playNext();
        },
        openExternal: async (path: string) => {
            if (path.startsWith("/track/") && state.currentTrack?.spotifyTrackId) {
                VencordNative.native.openExternal(`https://open.spotify.com/track/${state.currentTrack.spotifyTrackId}`);
                return;
            }
            await openCurrentExternal();
        },
    });
}

export function unregisterMusicControlsBridge() {
    unregisterExternalController(VIRTUAL_DEVICE_ID);
}

// ===== Mirrored Discord RPC =====

async function resolveRpcAsset(url?: string): Promise<string | undefined> {
    if (!url) return undefined;
    const cached = assetCache.get(url);
    if (cached) return cached;
    try {
        const [id] = await ApplicationAssetUtils.fetchAssetIds(RPC_APP_ID, [url]);
        if (id) {
            assetCache.set(url, id);
            return id;
        }
    } catch (err) {
        logger.debug("Failed to proxy cover image for RPC:", err);
    }
    return undefined;
}

function clearMirroredRpc() {
    FluxDispatcher.dispatch({
        type: "LOCAL_ACTIVITY_UPDATE",
        socketId: RPC_SOCKET_ID,
        activity: null,
    });
}

async function publishMirroredRpc(gen: number) {
    if (!settings.store.mirrorRpc) {
        clearMirroredRpc();
        return;
    }
    if (gen !== sessionGen || state.mode === "idle" || !state.currentTrack || !state.currentTrack.videoId || state.locallyPaused) {
        clearMirroredRpc();
        return;
    }

    const track = state.currentTrack;
    const largeImage = await resolveRpcAsset(track.coverUrl);
    if (gen !== sessionGen || state.locallyPaused) return;

    const durationSec = state.durationSec > 0 ? state.durationSec : (track.durationSec ?? 0);
    const now = Date.now();
    const useHostTimes = state.mode === "listen-along" && !manualSeekActive && state.hostTrack?.startMs != null;
    const startMs = useHostTimes ? state.hostTrack!.startMs! : Math.round(now - state.positionSec * 1000);
    const endMs = useHostTimes && state.hostTrack?.endMs != null
        ? state.hostTrack.endMs
        : (durationSec > 0 ? Math.round(startMs + durationSec * 1000) : undefined);

    const assets: ActivityAssets = {
        large_text: track.album || (state.mode === "listen-along" && state.hostName ? `Listening along with ${state.hostName}` : "YouTube Music"),
    };
    if (largeImage) assets.large_image = largeImage;

    const activity: Activity = {
        application_id: RPC_APP_ID,
        name: state.mode === "listen-along" ? (track.sourceName || "YouTube Music") : "YouTube Music",
        type: ActivityType.LISTENING,
        status_display_type: ActivityStatusDisplayType.STATE,
        details: track.title,
        state: track.artist || "YouTube Music",
        details_url: `https://music.youtube.com/watch?v=${track.videoId}`,
        timestamps: endMs ? { start: startMs, end: endMs } : { start: startMs },
        assets,
        flags: ActivityFlags.INSTANCE,
    };

    FluxDispatcher.dispatch({
        type: "LOCAL_ACTIVITY_UPDATE",
        socketId: RPC_SOCKET_ID,
        activity,
    });
}

// ===== Polling & Lifecycle =====

function clearMissingTimer() {
    if (missingGraceTimer != null) {
        clearTimeout(missingGraceTimer);
        missingGraceTimer = null;
    }
}

function stopPolling() {
    if (pollTimer != null) {
        clearInterval(pollTimer);
        pollTimer = null;
    }
}

function startPolling() {
    if (pollTimer != null) return;
    pollTimer = setInterval(() => {
        void pollAndSync();
    }, 1000);
}

async function pollAndSync() {
    const gen = sessionGen;
    if (state.mode === "idle" || !state.currentTrack?.videoId) return;

    const p = await getNative().getPlayerState();
    if (gen !== sessionGen || !state.currentTrack) return;

    if (p.videoId !== state.currentTrack.videoId) return;

    const durationSec = p.duration > 0
        ? p.duration
        : (state.currentTrack.durationSec ?? state.durationSec);

    const prevStatus = state.status;
    let nextStatus: PlayerStatus = state.status;
    if (state.locallyPaused) {
        nextStatus = "paused";
    } else if (p.adPlaying || !p.ready) {
        nextStatus = "buffering";
    } else {
        nextStatus = (p.paused && !p.ended) ? "buffering" : "playing";
    }

    setState({
        status: nextStatus,
        positionSec: p.ready ? p.currentTime : state.positionSec,
        durationSec,
    });

    if (p.ready) {
        pushMusicControlsState(prevStatus !== nextStatus);
        if (prevStatus !== "playing" && nextStatus === "playing") {
            void publishMirroredRpc(gen);
        }
    }

    // Solo mode auto-advance when current track finishes
    if (state.mode === "solo" && !state.locallyPaused && p.ready && p.ended && !autoAdvancing) {
        autoAdvancing = true;
        try {
            if (state.repeat === "track") {
                await seekTo(0);
            } else if (state.queue.length > 0 || state.repeat === "context") {
                await playNext(true);
            } else {
                setState({ locallyPaused: true, status: "paused" });
                clearMirroredRpc();
                pushMusicControlsState(true);
            }
        } finally {
            autoAdvancing = false;
        }
        return;
    }

    // Listen Along drift correction against host's live presence timestamp
    if (state.mode === "listen-along" && !state.locallyPaused && !manualSeekActive && !p.adPlaying && p.ready && state.hostTrack?.startMs != null) {
        const expectedSec = getExpectedElapsedSec(state.hostTrack, durationSec);
        const maxDrift = Math.max(1, settings.store.maxDriftSeconds ?? 2.5);
        const nearEnd = durationSec > 0 && expectedSec >= durationSec - 2;

        if (!nearEnd && Math.abs(p.currentTime - expectedSec) > maxDrift && Date.now() - lastSeekAt >= SEEK_COOLDOWN_MS) {
            lastSeekAt = Date.now();
            await getNative().seekPlayer(expectedSec, state.hostTrack.startMs);
            setState({ positionSec: expectedSec });
            pushMusicControlsState(true);
        }
    }
}

// ===== Solo Playback & Queue Actions =====

async function loadSoloTrack(track: QueueTrack, gen: number) {
    manualSeekActive = false;
    setState({
        mode: "solo",
        status: "buffering",
        error: null,
        currentTrack: track,
        positionSec: 0,
        durationSec: track.durationSec ?? 0,
        locallyPaused: false,
        hostUserId: null,
        hostName: null,
        hostAvatarUrl: null,
        hostTrack: null,
        resolved: null,
    });
    pushMusicControlsState(true);
    startPolling();

    const playRes = await getNative().loadAndPlay(track.videoId, null, track.durationSec, effectiveVolume());
    if (gen !== sessionGen) return;

    if (!playRes.ok) {
        logger.warn("Solo playback load failed:", playRes.error);
        setState({ status: "error", error: playRes.error });
        clearMirroredRpc();
        return;
    }

    void publishMirroredRpc(gen);
}

export async function playSongNow(song: SearchSongResult) {
    clearMissingTimer();
    ensureUnsubscribed();
    registerMusicControlsBridge();

    const vol = ensureDefaultVolume();
    const prev = state.mode === "solo" ? state.currentTrack : null;
    const nextHistory = prev ? [prev, ...state.history].slice(0, 50) : state.history;
    const track = songToQueueTrack(song);
    const gen = ++sessionGen;

    setState({ volume: vol, history: nextHistory });
    await loadSoloTrack(track, gen);
}

export async function enqueueSong(song: SearchSongResult, silent = false) {
    if (state.mode === "idle") {
        await playSongNow(song);
        return;
    }

    // If currently listening along, adding to queue still queues for when you switch / or plays next in solo
    const track = songToQueueTrack(song);
    if (unshuffledQueueIds) unshuffledQueueIds = [...unshuffledQueueIds, track.id];
    setState({ queue: [...state.queue, track] });
    if (!silent) {
        showToast({ text: `Queued: ${song.title}` });
    }
}

export async function playPlaylistNow(browseId: string, label?: string) {
    const res = await getNative().getPlaylistTracks(browseId, 80);
    if (!res.tracks.length) {
        showToast({ text: "Couldn't load tracks from that playlist.", variant: "critical" });
        return;
    }

    const [first, ...rest] = res.tracks.map(songToQueueTrack);
    clearMissingTimer();
    ensureUnsubscribed();
    registerMusicControlsBridge();

    const vol = ensureDefaultVolume();
    const gen = ++sessionGen;
    unshuffledQueueIds = state.shuffle ? rest.map(q => q.id) : null;
    setState({
        volume: vol,
        queue: state.shuffle ? fisherYatesShuffle(rest) : rest,
        history: [],
    });

    showToast({ text: `Playing ${label || res.title} (${res.tracks.length} tracks)` });
    await loadSoloTrack(first, gen);
}

export async function enqueuePlaylist(browseId: string, label?: string) {
    const res = await getNative().getPlaylistTracks(browseId, 80);
    if (!res.tracks.length) {
        showToast({ text: "Couldn't load tracks from that playlist.", variant: "critical" });
        return;
    }

    if (state.mode === "idle") {
        const [first, ...rest] = res.tracks.map(songToQueueTrack);
        clearMissingTimer();
        ensureUnsubscribed();
        registerMusicControlsBridge();

        const vol = ensureDefaultVolume();
        const gen = ++sessionGen;
        unshuffledQueueIds = state.shuffle ? rest.map(q => q.id) : null;
        setState({ volume: vol, queue: state.shuffle ? fisherYatesShuffle(rest) : rest });
        showToast({ text: `Playing ${label || res.title} (${res.tracks.length} tracks)` });
        await loadSoloTrack(first, gen);
        return;
    }

    const added = res.tracks.map(songToQueueTrack);
    if (unshuffledQueueIds) unshuffledQueueIds = [...unshuffledQueueIds, ...added.map(q => q.id)];
    setState({ queue: [...state.queue, ...(state.shuffle ? fisherYatesShuffle(added) : added)] });
    showToast({ text: `Queued ${added.length} tracks from ${label || res.title}` });
}

export async function playQueueIndex(index: number) {
    if (index < 0 || index >= state.queue.length) return;
    const chosen = state.queue[index];
    const remaining = state.queue.slice(index + 1);
    const prev = state.mode === "solo" ? state.currentTrack : null;
    const nextHistory = prev ? [prev, ...state.history].slice(0, 50) : state.history;

    clearMissingTimer();
    ensureUnsubscribed();
    registerMusicControlsBridge();

    const gen = ++sessionGen;
    setState({
        volume: ensureDefaultVolume(),
        queue: remaining,
        history: nextHistory,
    });
    await loadSoloTrack(chosen, gen);
}

export function removeQueueIndex(index: number) {
    if (index < 0 || index >= state.queue.length) return;
    setState({ queue: state.queue.filter((_, i) => i !== index) });
}

export function clearQueue() {
    unshuffledQueueIds = null;
    setState({ queue: [] });
}

export async function playNext(fromAutoAdvance = false) {
    if (state.mode !== "solo") return;
    const current = state.currentTrack;

    if (state.queue.length === 0) {
        if (state.repeat === "context" && state.history.length > 0) {
            const recycled = [...state.history].reverse();
            if (current) recycled.push(current);
            const [first, ...rest] = recycled;
            const gen = ++sessionGen;
            setState({ queue: rest, history: [] });
            await loadSoloTrack(first, gen);
            return;
        }
        if (state.repeat === "context" && current) {
            await seekTo(0);
            return;
        }
        if (!fromAutoAdvance) {
            showToast({ text: "Queue is empty" });
        }
        return;
    }

    const [nextTrack, ...remaining] = state.queue;
    const nextQueue = (state.repeat === "context" && current) ? [...remaining, current] : remaining;
    if (state.repeat === "context" && current && unshuffledQueueIds) {
        unshuffledQueueIds = [...unshuffledQueueIds.filter(id => id !== nextTrack.id), current.id];
    }
    const nextHistory = current ? [current, ...state.history].slice(0, 50) : state.history;

    const gen = ++sessionGen;
    setState({ queue: nextQueue, history: nextHistory });
    await loadSoloTrack(nextTrack, gen);
}

export async function playPrev() {
    if (state.mode !== "solo") return;
    if (state.positionSec > 3 || state.history.length === 0) {
        await seekTo(0);
        return;
    }

    const [prevTrack, ...restHistory] = state.history;
    const nextQueue = state.currentTrack ? [state.currentTrack, ...state.queue] : state.queue;
    const gen = ++sessionGen;
    setState({ queue: nextQueue, history: restHistory });
    await loadSoloTrack(prevTrack, gen);
}

// ===== Listen Along Mode =====

function scheduleHostStopCheck(hostName: string, expectedGen: number) {
    clearMissingTimer();
    missingGraceTimer = setTimeout(() => {
        missingGraceTimer = null;
        if (expectedGen !== sessionGen || state.mode !== "listen-along" || !state.hostUserId) return;
        if (getListeningActivity(state.hostUserId)) return;

        const remaining = state.durationSec > 0 ? state.durationSec - state.positionSec : 0;
        if (!state.locallyPaused && state.status === "playing" && remaining > 0.8 && remaining <= 15) {
            missingGraceTimer = setTimeout(() => {
                missingGraceTimer = null;
                if (expectedGen !== sessionGen || state.mode !== "listen-along" || !state.hostUserId) return;
                if (!getListeningActivity(state.hostUserId)) {
                    void stopPlayback(`${hostName} stopped playing music`);
                }
            }, Math.ceil(remaining * 1000) + 500);
            return;
        }

        void stopPlayback(`${hostName} stopped playing music`);
    }, HOST_MISSING_GRACE_MS);
}

async function resolveAndPlayHostTrack(track: ActiveTrackInfo, gen: number) {
    manualSeekActive = false;
    const initialElapsed = getExpectedElapsedSec(track);
    const initialDuration = track.durationMs != null ? track.durationMs / 1000 : 0;

    logger.info(
        `ListenAlong resolving "${track.title}" by "${track.artist}" | startMs=${track.startMs} endMs=${track.endMs} elapsed=${initialElapsed.toFixed(1)}s`
    );

    const placeholderTrack: QueueTrack = {
        id: `la-${gen}`,
        videoId: "",
        title: track.title,
        artist: track.artist,
        artists: track.artists,
        album: track.album,
        coverUrl: track.coverUrl,
        durationSec: initialDuration || null,
        spotifyTrackId: track.spotifyTrackId,
        sourceName: track.sourceName,
    };

    setState({
        mode: "listen-along",
        status: "resolving",
        error: null,
        hostTrack: track,
        resolved: null,
        currentTrack: placeholderTrack,
        positionSec: initialElapsed,
        durationSec: initialDuration,
    });
    pushMusicControlsState(true);

    const durationSec = track.durationMs != null ? Math.round(track.durationMs / 1000) : null;
    const res = await getNative().resolveTrack({
        title: track.title,
        artists: track.artists,
        album: track.album,
        durationSec,
        spotifyTrackId: track.spotifyTrackId,
        sourceName: track.sourceName,
    });

    if (gen !== sessionGen) return;

    if (!res.ok) {
        logger.warn("Track resolution failed:", res.error);
        setState({ status: "error", error: res.error });
        clearMirroredRpc();
        return;
    }

    const resolved = res.track;
    const durHint = track.durationMs != null ? track.durationMs / 1000 : (resolved.durationSec ?? null);
    const targetSec = getExpectedElapsedSec(track, resolved.durationSec);

    const activeTrack: QueueTrack = {
        id: `la-${gen}`,
        videoId: resolved.videoId,
        title: track.title,
        artist: track.artist || resolved.artist,
        artists: track.artists.length ? track.artists : resolved.artists,
        album: track.album || resolved.album,
        coverUrl: track.coverUrl || resolved.coverUrl,
        durationSec: durHint,
        spotifyTrackId: track.spotifyTrackId,
        sourceName: track.sourceName,
    };

    setState({
        status: state.locallyPaused ? "paused" : "buffering",
        resolved,
        currentTrack: activeTrack,
        positionSec: targetSec,
        durationSec: durHint ?? 0,
    });
    pushMusicControlsState(true);

    const playRes = await getNative().loadAndPlay(
        resolved.videoId,
        track.startMs,
        durHint,
        effectiveVolume()
    );
    if (gen !== sessionGen) return;

    if (!playRes.ok) {
        logger.warn("Playback load failed:", playRes.error);
        setState({ status: "error", error: playRes.error });
        clearMirroredRpc();
        return;
    }

    if (state.locallyPaused) {
        await getNative().setPlayerPaused(true);
    } else {
        lastSeekAt = Date.now();
        void publishMirroredRpc(gen);
    }
}

function handleHostActivityUpdate() {
    if (state.mode !== "listen-along" || !state.hostUserId) return;

    const activity = getListeningActivity(state.hostUserId);
    if (!activity) {
        if (missingGraceTimer == null) {
            scheduleHostStopCheck(state.hostName ?? "User", sessionGen);
        }
        return;
    }

    clearMissingTimer();
    const nextTrack = activityToTrackInfo(activity);
    if (!nextTrack) return;

    const prevTrack = state.hostTrack;

    if (!prevTrack || prevTrack.key !== nextTrack.key) {
        const gen = ++sessionGen;
        void resolveAndPlayHostTrack(nextTrack, gen);
        return;
    }

    const startDeltaMs = prevTrack.startMs != null && nextTrack.startMs != null
        ? Math.abs(nextTrack.startMs - prevTrack.startMs)
        : 0;

    if (startDeltaMs > 1500) {
        manualSeekActive = false;
        setState({ hostTrack: nextTrack });
        if (!state.locallyPaused && state.resolved) {
            const targetSec = getExpectedElapsedSec(nextTrack, state.resolved.durationSec);
            lastSeekAt = Date.now();
            setState({ positionSec: targetSec });
            void getNative().seekPlayer(targetSec, nextTrack.startMs);
            pushMusicControlsState(true);
            void publishMirroredRpc(sessionGen);
        }
    }
}

function onPresenceUpdates(event: { updates?: Array<{ user?: { id?: string; }; }>; }) {
    if (state.mode !== "listen-along" || !state.hostUserId) return;
    if (!event?.updates?.some(u => u?.user?.id === state.hostUserId)) return;
    handleHostActivityUpdate();
}

function ensureSubscribed() {
    if (subscribed) return;
    subscribed = true;
    FluxDispatcher.subscribe("PRESENCE_UPDATES", onPresenceUpdates);
}

function ensureUnsubscribed() {
    if (!subscribed) return;
    subscribed = false;
    FluxDispatcher.unsubscribe("PRESENCE_UPDATES", onPresenceUpdates);
}

export async function startListeningAlong(userId: string, fallbackActivity?: Activity | null) {
    const currentUserId = UserStore.getCurrentUser()?.id;
    if (userId === currentUserId) return;

    const activity = getListeningActivity(userId) ?? (isListeningActivity(fallbackActivity) ? fallbackActivity : null);
    if (!activity) {
        showToast({ text: "That user isn't listening to anything right now.", variant: "critical" });
        return;
    }

    const track = activityToTrackInfo(activity);
    if (!track) {
        showToast({ text: "Couldn't read track info from that activity.", variant: "critical" });
        return;
    }

    clearMissingTimer();
    ensureSubscribed();
    registerMusicControlsBridge();

    const gen = ++sessionGen;
    const { name, avatarUrl } = getHostDisplayInfo(userId);
    const vol = ensureDefaultVolume();

    setState({
        mode: "listen-along",
        hostUserId: userId,
        hostName: name,
        hostAvatarUrl: avatarUrl,
        volume: vol,
        locallyPaused: false,
        error: null,
    });

    startPolling();
    await resolveAndPlayHostTrack(track, gen);
}

// ===== Shared Playback Controls =====

export async function stopPlayback(reason?: string) {
    const wasActive = state.mode !== "idle";
    sessionGen++;
    manualSeekActive = false;
    unshuffledQueueIds = null;
    clearMissingTimer();
    stopPolling();
    ensureUnsubscribed();
    clearMirroredRpc();
    clearMusicControlsState();

    const prevVol = state.volume;
    const prevMuted = state.muted;
    const { favoriteSongs, favoritePlaylists } = state;
    state = { ...initialState(), volume: prevVol, muted: prevMuted, favoriteSongs, favoritePlaylists };
    emit();

    await getNative().stopPlayer().catch(() => { });

    if (wasActive && reason) {
        showToast({ text: `Stopped: ${reason}` });
    }
}

export async function togglePause() {
    if (state.mode === "idle" || !state.currentTrack?.videoId) return;
    const nextPaused = !state.locallyPaused;
    setState({
        locallyPaused: nextPaused,
        status: nextPaused ? "paused" : "playing",
    });

    if (nextPaused) {
        await getNative().setPlayerPaused(true);
        clearMirroredRpc();
        pushMusicControlsState(true);
    } else {
        if (state.mode === "listen-along" && state.hostTrack?.startMs != null) {
            manualSeekActive = false;
            const targetSec = getExpectedElapsedSec(state.hostTrack, state.resolved?.durationSec);
            lastSeekAt = Date.now();
            setState({ positionSec: targetSec });
            await getNative().seekPlayer(targetSec, state.hostTrack.startMs);
        }
        await getNative().setPlayerPaused(false);
        pushMusicControlsState(true);
        void publishMirroredRpc(sessionGen);
    }
}

export async function seekTo(targetSec: number) {
    if (state.mode === "idle" || !state.currentTrack?.videoId) return;
    const clamped = Math.max(0, state.durationSec > 1 ? Math.min(targetSec, state.durationSec - 0.5) : targetSec);
    if (state.mode === "listen-along") manualSeekActive = true;
    lastSeekAt = Date.now();
    setState({ positionSec: clamped });
    await getNative().seekPlayer(clamped, null);
    pushMusicControlsState(true);
    if (!state.locallyPaused) {
        void publishMirroredRpc(sessionGen);
    }
}

export async function resyncNow() {
    if (state.mode !== "listen-along" || !state.hostTrack || !state.resolved) return;
    // Re-read fresh activity from PresenceStore in case timestamps refreshed
    if (state.hostUserId) {
        const fresh = getListeningActivity(state.hostUserId);
        const freshInfo = fresh ? activityToTrackInfo(fresh) : null;
        if (freshInfo && freshInfo.key === state.hostTrack.key) {
            setState({ hostTrack: freshInfo });
        }
    }
    if (state.hostTrack.startMs == null) return;
    manualSeekActive = false;
    const targetSec = getExpectedElapsedSec(state.hostTrack, state.resolved.durationSec);
    lastSeekAt = Date.now();
    setState({ positionSec: targetSec });
    await getNative().seekPlayer(targetSec, state.hostTrack.startMs);
    pushMusicControlsState(true);
    if (!state.locallyPaused) {
        void publishMirroredRpc(sessionGen);
    }
}

export async function setVolume(vol01: number) {
    const clamped = Math.max(0, Math.min(1, vol01));
    setState({ volume: clamped, muted: clamped === 0 });
    await getNative().setPlayerVolume(clamped);
    pushMusicControlsState(false);
}

export async function toggleMute() {
    const nextMuted = !state.muted;
    const vol = nextMuted ? 0 : (state.volume > 0 ? state.volume : 0.7);
    setState({ muted: nextMuted, volume: nextMuted ? state.volume : vol });
    await getNative().setPlayerVolume(nextMuted ? 0 : vol);
    pushMusicControlsState(false);
}

export async function openCurrentExternal() {
    if (!state.currentTrack?.videoId) return;
    await getNative().openTrackExternal(state.currentTrack.videoId);
}

export function refreshRpcMirror() {
    if (state.mode !== "idle" && state.currentTrack?.videoId && !state.locallyPaused) {
        void publishMirroredRpc(sessionGen);
    } else {
        clearMirroredRpc();
    }
}

// ===== Favorites Persistence =====

let favoritesLoaded = false;

export async function loadFavorites() {
    if (favoritesLoaded) return;
    favoritesLoaded = true;
    try {
        const saved = await DataStore.get<StoredFavorites>(FAVORITES_KEY);
        if (saved && typeof saved === "object") {
            setState({
                favoriteSongs: Array.isArray(saved.songs) ? saved.songs : [],
                favoritePlaylists: Array.isArray(saved.playlists) ? saved.playlists : [],
            });
        }
    } catch (err) {
        logger.warn("Failed to load favorites:", err);
    }
}

async function persistFavorites(songs: SearchSongResult[], playlists: SearchPlaylistResult[]) {
    try {
        await DataStore.set(FAVORITES_KEY, { songs, playlists } satisfies StoredFavorites);
    } catch (err) {
        logger.warn("Failed to save favorites:", err);
    }
}

export function isSongFavorited(videoId?: string | null): boolean {
    if (!videoId) return false;
    return state.favoriteSongs.some(s => s.videoId === videoId);
}

export function isPlaylistFavorited(browseId?: string | null): boolean {
    if (!browseId) return false;
    const normalized = browseId.startsWith("VL") ? browseId : `VL${browseId}`;
    return state.favoritePlaylists.some(p => {
        const pid = p.browseId.startsWith("VL") ? p.browseId : `VL${p.browseId}`;
        return pid === normalized;
    });
}

export function toggleFavoriteSong(song: SearchSongResult) {
    if (!song?.videoId) return;
    const exists = state.favoriteSongs.some(s => s.videoId === song.videoId);
    const nextSongs = exists
        ? state.favoriteSongs.filter(s => s.videoId !== song.videoId)
        : [song, ...state.favoriteSongs];
    setState({ favoriteSongs: nextSongs });
    void persistFavorites(nextSongs, state.favoritePlaylists);
    showToast({ text: exists ? `Removed "${song.title}" from Favorites` : `Favorited "${song.title}"` });
}

export function toggleFavoriteCurrentTrack() {
    const t = state.currentTrack;
    if (!t?.videoId) return;
    const durText = t.durationSec && t.durationSec > 0
        ? `${Math.floor(t.durationSec / 60)}:${String(Math.floor(t.durationSec % 60)).padStart(2, "0")}`
        : undefined;
    toggleFavoriteSong({
        videoId: t.videoId,
        title: t.title,
        artist: t.artist,
        artists: t.artists,
        album: t.album,
        coverUrl: t.coverUrl,
        durationSec: t.durationSec,
        durationText: durText,
    });
}

export function toggleFavoritePlaylist(playlist: SearchPlaylistResult) {
    if (!playlist?.browseId) return;
    const normalized = playlist.browseId.startsWith("VL") ? playlist.browseId : `VL${playlist.browseId}`;
    const exists = isPlaylistFavorited(normalized);
    const nextPlaylists = exists
        ? state.favoritePlaylists.filter(p => (p.browseId.startsWith("VL") ? p.browseId : `VL${p.browseId}`) !== normalized)
        : [{ ...playlist, browseId: normalized }, ...state.favoritePlaylists];
    setState({ favoritePlaylists: nextPlaylists });
    void persistFavorites(state.favoriteSongs, nextPlaylists);
    showToast({ text: exists ? `Removed "${playlist.title}" from Favorites` : `Favorited playlist "${playlist.title}"` });
}

export async function playAllFavoriteSongs() {
    if (!state.favoriteSongs.length) return;
    const [first, ...rest] = state.favoriteSongs.map(songToQueueTrack);
    clearMissingTimer();
    ensureUnsubscribed();
    registerMusicControlsBridge();

    const gen = ++sessionGen;
    unshuffledQueueIds = state.shuffle ? rest.map(q => q.id) : null;
    setState({
        volume: ensureDefaultVolume(),
        queue: state.shuffle ? fisherYatesShuffle(rest) : rest,
        history: [],
    });
    await loadSoloTrack(first, gen);
}

export async function enqueueAllFavoriteSongs() {
    if (!state.favoriteSongs.length) return;
    if (state.mode === "idle") {
        await playAllFavoriteSongs();
        return;
    }
    const added = state.favoriteSongs.map(songToQueueTrack);
    setState({ queue: [...state.queue, ...added] });
    showToast({ text: `Queued ${added.length} favorite songs` });
}

// ===== Search & URL Helpers =====

export async function searchYtmSongs(query: string): Promise<SearchSongResult[]> {
    return getNative().searchSongs(query, 15);
}

export async function searchYtmPlaylists(query: string): Promise<SearchPlaylistResult[]> {
    return getNative().searchPlaylists(query, 12);
}

export async function fetchYtmPlaylist(browseIdOrListId: string): Promise<{ title: string; tracks: SearchSongResult[]; }> {
    return getNative().getPlaylistTracks(browseIdOrListId, 80);
}

export async function fetchYtmVideo(videoId: string): Promise<SearchSongResult | null> {
    return getNative().getTrackByVideoId(videoId);
}

export function parseYouTubeUrl(input: string): { type: "playlist"; listId: string; } | { type: "video"; videoId: string; } | null {
    const trimmed = input.trim();
    if (!/^https?:\/\//i.test(trimmed)) return null;
    try {
        const u = new URL(trimmed);
        const host = u.hostname.replace(/^www\./, "").toLowerCase();
        if (host === "youtu.be") {
            const vid = u.pathname.replace(/^\//, "").split("/")[0];
            if (vid && vid.length >= 10) return { type: "video", videoId: vid };
        }
        if (host === "youtube.com" || host === "music.youtube.com" || host === "m.youtube.com") {
            const list = u.searchParams.get("list");
            const vid = u.searchParams.get("v");
            if (list && (u.pathname.includes("/playlist") || !vid)) {
                return { type: "playlist", listId: list };
            }
            if (vid && vid.length >= 10) return { type: "video", videoId: vid };
            if (list) return { type: "playlist", listId: list };
        }
    } catch { }
    return null;
}
