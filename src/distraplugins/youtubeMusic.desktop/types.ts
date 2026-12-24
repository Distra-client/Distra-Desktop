/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface TrackQuery {
    title: string;
    artists: string[];
    album?: string;
    durationSec?: number | null;
    spotifyTrackId?: string | null;
    sourceName?: string;
}

export interface ResolvedTrack {
    videoId: string;
    title: string;
    artist: string;
    artists: string[];
    album?: string;
    coverUrl?: string;
    durationSec: number | null;
    score: number;
    matchSource: "ytmusic-songs" | "ytmusic-videos";
}

export interface SearchSongResult {
    videoId: string;
    title: string;
    artist: string;
    artists: string[];
    album?: string;
    coverUrl?: string;
    durationSec: number | null;
    durationText?: string;
}

export interface SearchPlaylistResult {
    browseId: string;
    title: string;
    subtitle: string;
    coverUrl?: string;
}

export interface QueueTrack {
    id: string;
    videoId: string;
    title: string;
    artist: string;
    artists: string[];
    album?: string;
    coverUrl?: string;
    durationSec: number | null;
    spotifyTrackId?: string | null;
    sourceName: string;
}

export interface PlayerPlaybackState {
    ready: boolean;
    videoId: string | null;
    currentTime: number;
    duration: number;
    paused: boolean;
    ended: boolean;
    adPlaying: boolean;
}

export interface ActiveTrackInfo {
    key: string;
    title: string;
    artist: string;
    artists: string[];
    album?: string;
    coverUrl?: string;
    startMs: number | null;
    endMs: number | null;
    durationMs: number | null;
    spotifyTrackId: string | null;
    sourceName: string;
}

export type PlaybackMode = "idle" | "solo" | "listen-along";
export type PlayerStatus = "idle" | "resolving" | "buffering" | "playing" | "paused" | "error";
export type RepeatMode = "off" | "context" | "track";
