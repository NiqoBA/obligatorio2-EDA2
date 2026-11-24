import { openVoiceSegment } from "@/modules/roleplay/voice-service";
import { voiceRoute } from "../handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return voiceRoute(request, params, (actor, id, body, meta) => openVoiceSegment(actor, id, body, meta));
}
