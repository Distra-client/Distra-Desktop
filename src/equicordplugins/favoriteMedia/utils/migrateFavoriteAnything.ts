/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DataStore } from "@api/index";
import { Logger } from "@utils/Logger";
import { FluxDispatcher, showToast, UserSettingsActionCreators, UserSettingsProtoStore } from "@webpack/common";
import { inflateSync } from "fflate";

import { Media, MediaType } from "../types";
import { addMedia, isFavorited, loadAllMediaData } from "./mediaManager";

const logger = new Logger("FavoriteMedia");
const MIGRATION_FLAG_KEY = "FavoriteMedia_migratedFavoriteAnything_v1";

const decoder = new TextDecoder();

const GIF_HOSTS = [
    "tenor.com",
    "media.tenor.com",
    "c.tenor.com",
    "giphy.com",
    "media.giphy.com",
    "klipy.com",
    "gfycat.com",
    "redgifs.com"
];

interface ProtoFavoriteGif {
    format?: number; // 0 = NONE (FavoriteAnything attachment), 1 = IMAGE, 2 = VIDEO
    src?: string;
    width?: number;
    height?: number;
    order?: number;
}

function decodeBase64Url(raw: string): Uint8Array {
    const normalized = raw.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

function decodeFavoriteAnythingAttachment(src: string): {
    url: string;
    filename: string;
    contentType: string;
    title?: string;
} | null {
    try {
        const hash = new URL(src).hash.replace(/^#/, "");
        if (!hash) return null;

        const inflated = inflateSync(decodeBase64Url(hash));
        const parsed = JSON.parse(decoder.decode(inflated));
        if (!Array.isArray(parsed) || parsed[0] !== 0 || !Array.isArray(parsed[1])) return null;

        const [, filename, , path, contentType, title] = parsed[1];
        if (typeof path !== "string" || !path) return null;

        const cdnHost = (window as any).GLOBAL_ENV?.CDN_HOST || "cdn.discordapp.com";
        const url = new URL(path, `https://${cdnHost}`).toString();

        return {
            url,
            filename: typeof filename === "string" && filename ? filename : "media",
            contentType: typeof contentType === "string" ? contentType : "",
            title: typeof title === "string" && title.trim() ? title.trim() : undefined
        };
    } catch {
        return null;
    }
}

function isGifHostOrExt(urlStr: string): boolean {
    try {
        const parsed = new URL(urlStr);
        const host = parsed.hostname.toLowerCase();
        if (GIF_HOSTS.some(h => host === h || host.endsWith(`.${h}`))) return true;
        const lowerPath = parsed.pathname.toLowerCase();
        if (lowerPath.endsWith(".gif") || lowerPath.endsWith(".gifv")) return true;
        if (parsed.searchParams.get("format")?.toLowerCase() === "gif") return true;
        return false;
    } catch {
        return urlStr.toLowerCase().includes(".gif");
    }
}

function classifyByContentTypeOrUrl(contentType: string, urlStr: string, protoFormat?: number): MediaType | null {
    const ct = contentType.toLowerCase();
    if (ct === "image/gif") return null;
    if (ct.startsWith("image/")) return "image";
    if (ct.startsWith("video/")) return "video";
    if (ct.startsWith("audio/")) return "audio";

    let pathname = urlStr.toLowerCase();
    try {
        pathname = new URL(urlStr).pathname.toLowerCase();
    } catch { }

    if (/\.(gif|gifv)$/.test(pathname)) return null;
    if (/\.(png|jpe?g|webp|avif|bmp|svg|ico|tiff?)$/.test(pathname)) return "image";
    if (/\.(mp4|webm|mov|avi|mkv|m4v)$/.test(pathname)) return "video";
    if (/\.(mp3|wav|ogg|flac|m4a|aac|wma|opus)$/.test(pathname)) return "audio";

    // FavoriteAnything format 0 is a generic file attachment when no image/video/audio match
    if (protoFormat === 0) return "file";
    return null;
}

function extractName(urlStr: string, fallback = "media"): string {
    try {
        const pathname = new URL(urlStr).pathname;
        const filename = pathname.split("/").pop() || fallback;
        return decodeURIComponent(filename).replace(/\.[^.]+$/, "") || fallback;
    } catch {
        return fallback;
    }
}

export async function importFromFavoriteAnything(showFeedback = false): Promise<number> {
    try {
        await loadAllMediaData();

        if (UserSettingsActionCreators?.FrecencyUserSettingsActionCreators?.loadIfNecessary) {
            await Promise.resolve(UserSettingsActionCreators.FrecencyUserSettingsActionCreators.loadIfNecessary()).catch(() => { });
        }

        const gifs: Record<string, ProtoFavoriteGif> | undefined =
            UserSettingsProtoStore?.frecencyWithoutFetchingLatest?.favoriteGifs?.gifs;

        if (!gifs || typeof gifs !== "object") {
            if (showFeedback) {
                showToast({ text: "No FavoriteAnything items found to import" });
            }
            return 0;
        }

        // Preserve original order (oldest first so unshift puts newest at the top)
        const entries = Object.entries(gifs).sort(([, a], [, b]) => (a?.order ?? 0) - (b?.order ?? 0));
        let importedCount = 0;

        for (const [keyUrl, item] of entries) {
            if (!item) continue;

            if (item.format === 0 && item.src) {
                const decoded = decodeFavoriteAnythingAttachment(item.src);
                if (!decoded) continue;

                const type = classifyByContentTypeOrUrl(decoded.contentType, decoded.url, 0);
                if (!type) continue;
                if (isFavorited(type, decoded.url)) continue;

                const media: Media = {
                    url: decoded.url,
                    name: decoded.title || decoded.filename.replace(/\.[^.]+$/, "") || extractName(decoded.url),
                    width: item.width || undefined,
                    height: item.height || undefined
                };
                await addMedia(type, media);
                importedCount++;
                continue;
            }

            // Non-GIF images/videos/audio saved into the GIF tab via FavoriteAnything
            if (isGifHostOrExt(keyUrl) || (item.src && isGifHostOrExt(item.src))) continue;

            const type = classifyByContentTypeOrUrl("", keyUrl, item.format);
            if (!type) continue;
            if (isFavorited(type, keyUrl)) continue;

            const media: Media = {
                url: keyUrl,
                name: extractName(keyUrl),
                width: item.width || undefined,
                height: item.height || undefined,
                poster: type === "video" && item.src && item.src !== keyUrl ? item.src : undefined
            };
            await addMedia(type, media);
            importedCount++;
        }

        if (importedCount > 0) {
            FluxDispatcher.dispatch({ type: "FM_MEDIA_UPDATED" });
            logger.info(`Imported ${importedCount} non-GIF item(s) from FavoriteAnything`);
        }

        if (showFeedback) {
            showToast({
                text: importedCount > 0
                    ? `Imported ${importedCount} item${importedCount === 1 ? "" : "s"} from FavoriteAnything`
                    : "No new non-GIF items found in FavoriteAnything",
                variant: importedCount > 0 ? "success" : "default"
            });
        }

        return importedCount;
    } catch (err) {
        logger.error("Failed to import items from FavoriteAnything:", err);
        if (showFeedback) {
            showToast({ text: "Failed to import from FavoriteAnything", variant: "critical" });
        }
        return 0;
    }
}

export async function migrateFavoriteAnythingOnce(): Promise<void> {
    try {
        const alreadyMigrated = await DataStore.get<boolean>(MIGRATION_FLAG_KEY);
        if (alreadyMigrated) return;

        await importFromFavoriteAnything(false);
        await DataStore.set(MIGRATION_FLAG_KEY, true);
    } catch (err) {
        logger.error("Automatic FavoriteAnything migration failed:", err);
    }
}
