import { P5_VERSION } from "@p5stage/shared";
import type { APIRoute } from "astro";
import rows from "virtual:p5-reference";

// 静的な JSON にして、補完の Worker と独立して初回表示時に取得・再試行できるようにする。
export const prerender = true;
export const GET: APIRoute = () => Response.json({ version: P5_VERSION, rows });
