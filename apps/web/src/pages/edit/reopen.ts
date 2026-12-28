/**
 * 前の版のエディタの「開き直す」の行き先 (#586)。今のエディタはその場で動かし直す (#681) ので、
 * すぐエディタへ戻す。開いたままの古い画面のために残してある (ADR 0158 決定 3。#681 が本番に
 * 出てから 14 日たったら消してよい)。言語は入口が付ける (`lib/i18n/response.ts`)。
 */
import type { APIRoute } from "astro";

export const prerender = false;

export const GET: APIRoute = ({ url, redirect }) =>
  redirect(`/edit${url.search}`, 302);
