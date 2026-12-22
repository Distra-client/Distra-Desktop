/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Distra Sync (built in; its settings are in the Cloud tab, CloudSection.tsx): keeps PinDMs, BlockKeywords and Timezones the same here and in Distra for iOS,
// through one JSON file in a private GitHub Gist or on your own server. The format and merge rules
// are shared with iOS: https://github.com/Distra-client/Distra-iOS/blob/main/docs/SYNC.md

import * as DataStore from "@api/DataStore";
import { definePluginSettings, Settings } from "@api/Settings";
import { EquicordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import { FluxDispatcher, showToast } from "@webpack/common";

const logger = new Logger("DistraSync");
const FILE = "distra-sync.json";
const FORMAT = "distra-sync";
const VERSION = 1;
const TIMEZONES_KEY = "vencord-timezones";
const SYNC_EVERY_MS = 5 * 60_000;
const CHECK_EVERY_MS = 15_000;
const AFTER_CHANGE_MS = 5_000;

interface Section { updatedAt: number; by: string; data: any; }
interface Envelope { format: string; version: number; sections: Record<string, Section>; }

export const settings = definePluginSettings({
    backend: {
        type: OptionType.SELECT,
        description: "Where the sync file lives",
        options: [
            { label: "Off", value: "none", default: true },
            { label: "GitHub Gist (token with the gist scope)", value: "gist" },
            { label: "Your own server (GET/PUT of one JSON file)", value: "endpoint" },
        ],
    },
    gistToken: { type: OptionType.STRING, description: "GitHub token (gist scope)", default: "" },
    gistId: { type: OptionType.STRING, description: "Gist ID (empty: created on the first sync)", default: "" },
    endpointUrl: { type: OptionType.STRING, description: "Server URL (GET and PUT of one JSON file)", default: "" },
    endpointToken: { type: OptionType.STRING, description: "Server bearer token (optional)", default: "" },
    syncPinDms: { type: OptionType.BOOLEAN, description: "Sync PinDMs categories", default: true },
    syncBlockKeywords: { type: OptionType.BOOLEAN, description: "Sync BlockKeywords words (BlockKeywords applies them after a restart)", default: true },
    syncTimezones: { type: OptionType.BOOLEAN, description: "Sync Timezones you set for people", default: true },
}).withPrivateSettings<{ localUpdatedAt?: Record<string, number>; }>();

// ---------------------------------------------------------------- sections

const pluginSettings = (name: string) => (Settings.plugins[name] ??= { enabled: false }) as any;
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value ?? null));

const splitWords = (input: string) => input
    .replace(/\[([^\]]*)\]/g, m => m.replace(/,/g, "\x00"))
    .replace(/\{(\d+,?\d*|,\d+)\}/g, m => m.replace(",", "\x00"))
    .split(",")
    .map(s => s.replace(/\x00/g, ",").trim())
    .filter(Boolean);

interface SyncSection {
    id: string;
    on(): boolean;
    read(): Promise<any>;
    write(data: any): Promise<void>;
}

const SECTIONS: SyncSection[] = [
    {
        id: "pinDms",
        on: () => settings.store.syncPinDms,
        read: async () => {
            const s = pluginSettings("PinDMs");
            return { categories: clone(s.userBasedCategoryList ?? {}), pinOrder: s.pinOrder === 1 || s.pinOrder === "custom" ? "custom" : "recent", canCollapseDmSection: !!s.canCollapseDmSection };
        },
        write: async data => {
            const s = pluginSettings("PinDMs");
            if (data?.categories && typeof data.categories === "object") {
                // In place: PinDMs keeps a reference to the current user's array from startup.
                const lists = (s.userBasedCategoryList ??= {});
                for (const [userId, categories] of Object.entries<any>(clone(data.categories))) {
                    if (!Array.isArray(categories)) continue;
                    const list = (lists[userId] ??= []);
                    list.splice(0, list.length, ...categories);
                }
            }
            if (typeof data?.canCollapseDmSection === "boolean") s.canCollapseDmSection = data.canCollapseDmSection;
            // Desktop stores the order as an enum (0 recent, 1 custom).
            if (data?.pinOrder === "recent" || data?.pinOrder === "custom") s.pinOrder = typeof s.pinOrder === "number" ? (data.pinOrder === "custom" ? 1 : 0) : data.pinOrder;
            // What PinDMs itself does after a settings change, to redraw the DM list.
            FluxDispatcher.dispatch({ type: "FRIENDS_LIST_TEAR_DOWN" });
        },
    },
    {
        id: "blockKeywords",
        on: () => settings.store.syncBlockKeywords,
        read: async () => {
            const s = pluginSettings("BlockKeywords");
            return { keywords: splitWords(s.blockedWords ?? ""), useRegex: !!s.useRegex, caseSensitive: !!s.caseSensitive };
        },
        write: async data => {
            const s = pluginSettings("BlockKeywords");
            if (Array.isArray(data?.keywords)) s.blockedWords = data.keywords.filter((k: unknown) => typeof k === "string" && k).join(", ");
            if (typeof data?.useRegex === "boolean") s.useRegex = data.useRegex;
            if (typeof data?.caseSensitive === "boolean") s.caseSensitive = data.caseSensitive;
        },
    },
    {
        id: "timezones",
        on: () => settings.store.syncTimezones,
        read: async () => ({ zones: clone((await DataStore.get<Record<string, string>>(TIMEZONES_KEY)) ?? {}) }),
        write: async data => {
            if (data?.zones && typeof data.zones === "object") await DataStore.set(TIMEZONES_KEY, clone(data.zones));
        },
    },
];

// ---------------------------------------------------------------- backends

const Native = VencordNative.pluginHelpers.DistraSync as PluginNative<typeof import("./native")>;

interface Reply { status: number; text: string; }

async function http(url: string, method: string, headers: Record<string, string>, what: string, body?: string, allow404 = false): Promise<Reply> {
    const reply = await Native.request(url, method, headers, body);
    if (reply.error) throw new Error(`${what}: ${reply.error}`);
    if ((reply.status >= 200 && reply.status < 300) || (allow404 && reply.status === 404)) return reply;
    throw new Error(`${what}: ${reply.status} ${reply.text.slice(0, 120)}`);
}

interface Backend { get(): Promise<string>; put(text: string): Promise<void>; }

function backend(): Backend | null {
    const s = settings.store;
    if (s.backend === "gist" && s.gistToken.trim()) {
        const headers = { Authorization: `Bearer ${s.gistToken.trim()}`, Accept: "application/vnd.github+json", "Content-Type": "application/json", "User-Agent": "DistraSync" };
        return {
            async get() {
                if (!s.gistId) return "";
                const file = JSON.parse((await http(`https://api.github.com/gists/${s.gistId}`, "GET", headers, "GitHub")).text)?.files?.[FILE];
                if (!file) return "";
                return file.truncated && file.raw_url ? (await http(file.raw_url, "GET", headers, "GitHub")).text : file.content ?? "";
            },
            async put(text) {
                const reply = await http(s.gistId ? `https://api.github.com/gists/${s.gistId}` : "https://api.github.com/gists", s.gistId ? "PATCH" : "POST", headers, "GitHub",
                    JSON.stringify({ description: "Distra sync", files: { [FILE]: { content: text } }, ...(s.gistId ? {} : { public: false }) }));
                if (!s.gistId) s.gistId = JSON.parse(reply.text).id;
            },
        };
    }
    if (s.backend === "endpoint" && /^https?:\/\//.test(s.endpointUrl.trim())) {
        const headers: Record<string, string> = { "Content-Type": "application/json", ...(s.endpointToken.trim() ? { Authorization: `Bearer ${s.endpointToken.trim()}` } : {}) };
        return {
            async get() {
                const reply = await http(s.endpointUrl.trim(), "GET", headers, "Sync server", undefined, true);
                return reply.status === 404 ? "" : reply.text;
            },
            async put(text) {
                await http(s.endpointUrl.trim(), "PUT", headers, "Sync server", text);
            },
        };
    }
    return null;
}

// ---------------------------------------------------------------- envelope (same rules as iOS)

function parseEnvelope(text: string): Envelope {
    if (!text) return { format: FORMAT, version: VERSION, sections: {} };
    const parsed = JSON.parse(text);
    if (parsed?.format !== FORMAT) throw new Error("Not a Distra sync file");
    if (Math.floor(parsed.version) !== VERSION) throw new Error(`Sync file version ${parsed.version} isn't supported; update Distra`);
    const sections: Record<string, Section> = {};
    for (const [name, s] of Object.entries<any>(parsed.sections ?? {})) {
        if (s && typeof s.updatedAt === "number" && "data" in s) sections[name] = { updatedAt: s.updatedAt, by: String(s.by ?? "?"), data: s.data };
    }
    return { format: FORMAT, version: VERSION, sections };
}

// ---------------------------------------------------------------- sync

const snapshots = new Map<string, string>();
let syncing: Promise<string> | undefined;
let changeTimer: ReturnType<typeof setTimeout> | undefined;
let timers: ReturnType<typeof setInterval>[] = [];

const localUpdatedAt = (): Record<string, number> => ({ ...settings.store.localUpdatedAt });
// Replaced as a whole: nested writes to a private setting aren't saved.
const setLocalUpdatedAt = (id: string, at: number) => void (settings.store.localUpdatedAt = { ...settings.store.localUpdatedAt, [id]: at });
const active = () => SECTIONS.filter(section => section.on());

async function checkForChanges() {
    for (const section of active()) {
        const now = JSON.stringify(await section.read());
        const before = snapshots.get(section.id);
        snapshots.set(section.id, now);
        if (before === undefined || before === now) continue;
        setLocalUpdatedAt(section.id, Date.now());
        clearTimeout(changeTimer);
        changeTimer = setTimeout(() => void syncNow().catch(() => { }), AFTER_CHANGE_MS);
    }
}

export function syncNow(): Promise<string> {
    return syncing ??= (async () => {
        try {
            const store = backend();
            if (!store) throw new Error("Choose where to sync first");
            const remote = parseEnvelope(await store.get());
            const next: Envelope = { ...remote, sections: { ...remote.sections } };
            const pulled: string[] = [];
            let changed = false;
            for (const section of active()) {
                const mine = { updatedAt: localUpdatedAt()[section.id] ?? 0, data: await section.read() };
                const theirs = remote.sections[section.id];
                if (theirs && theirs.updatedAt > mine.updatedAt) {
                    await section.write(theirs.data);
                    setLocalUpdatedAt(section.id, theirs.updatedAt);
                    snapshots.set(section.id, JSON.stringify(await section.read()));
                    pulled.push(section.id);
                } else if (!theirs || mine.updatedAt > theirs.updatedAt) {
                    next.sections[section.id] = { updatedAt: mine.updatedAt, by: "desktop", data: mine.data };
                    changed = true;
                }
            }
            if (changed) await store.put(JSON.stringify(next, null, 2));
            const summary = [pulled.length ? `got ${pulled.join(", ")}` : "", changed ? "sent changes" : ""].filter(Boolean).join("; ") || "up to date";
            logger.info(`Synced: ${summary}`);
            return summary;
        } finally {
            syncing = undefined;
        }
    })();
}

export default definePlugin({
    name: "DistraSync",
    description: "Keeps PinDMs, BlockKeywords and Timezones in sync with Distra for iOS, through a private GitHub Gist or your own server. Set it up in the Cloud tab.",
    authors: [EquicordDevs.mmeta],
    // Built in: always on, and does nothing until a backend is chosen in the Cloud tab.
    required: true,
    settings,

    toolboxActions: {
        "Sync now"() {
            syncNow().then(
                summary => showToast({ text: `Distra Sync: ${summary}`, variant: "success" }),
                e => showToast({ text: `Distra Sync failed: ${e?.message ?? e}`, variant: "critical" }),
            );
        },
    },

    async start() {
        for (const section of active()) snapshots.set(section.id, JSON.stringify(await section.read()));
        timers = [
            setInterval(() => void checkForChanges(), CHECK_EVERY_MS),
            setInterval(() => { if (backend()) void syncNow().catch(e => logger.warn("Sync failed", e)); }, SYNC_EVERY_MS),
        ];
        if (backend()) setTimeout(() => void syncNow().catch(e => logger.warn("Sync failed", e)), 5_000);
    },

    stop() {
        timers.forEach(clearInterval);
        timers = [];
        clearTimeout(changeTimer);
    },
});
