// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

/** `text` as a regular expression matching exactly it: every character
 * the syntax reads as an operator escaped, the backslash included. */
export const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
