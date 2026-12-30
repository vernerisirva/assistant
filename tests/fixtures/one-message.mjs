/**
 * How long a text is when OpenClaw sends it to Telegram. It cuts one after 4,000 characters, counted as formatted text, in
 * which an “&” takes five. No setting raises that, although Telegram itself takes 4,096.
 */
export const ONE_MESSAGE = 4_000;
const WRITTEN = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };
export const lengthAsSent = (text) => text.replace(/[&<>]/g, (character) => WRITTEN[character]).length;
