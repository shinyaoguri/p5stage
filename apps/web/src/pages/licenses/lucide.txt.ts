import type { APIRoute } from "astro";
import license from "lucide-static/LICENSE?raw";

// Lucide と元の Feather のライセンスを、使用中の版からそのまま配る。
export const prerender = true;
export const GET: APIRoute = () => new Response(license);
