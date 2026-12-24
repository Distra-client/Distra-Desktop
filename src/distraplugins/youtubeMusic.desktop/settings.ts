/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";

let mirrorRpcListener: (() => void) | null = null;

export function setMirrorRpcListener(fn: (() => void) | null) {
    mirrorRpcListener = fn;
}

export const settings = definePluginSettings({
    defaultVolume: {
        type: OptionType.SLIDER,
        description: "Default playback volume",
        default: 70,
        markers: [0, 25, 50, 70, 100],
        stickToMarkers: false,
    },
    mirrorRpc: {
        type: OptionType.BOOLEAN,
        description: "Show what you're listening to on your Discord Rich Presence",
        default: true,
        onChange: () => mirrorRpcListener?.(),
    },
    showSearchBar: {
        type: OptionType.BOOLEAN,
        description: "Keep the YouTube Music search bar docked above your account/music controls panel",
        default: true,
    },
    maxDriftSeconds: {
        type: OptionType.SLIDER,
        description: "Maximum allowed drift (seconds) before re-syncing during Listen Along",
        default: 2.5,
        markers: [1, 2, 2.5, 3, 5],
        stickToMarkers: false,
    },
    showMatchBadge: {
        type: OptionType.BOOLEAN,
        description: "Show match confidence percentage while listening along",
        default: true,
    },
    showOnOtherMusicRpcs: {
        type: OptionType.BOOLEAN,
        description: "Also show Listen Along on non-Spotify music RPC cards (Apple Music, Tidal, Last.fm, etc.)",
        default: true,
    },
});
