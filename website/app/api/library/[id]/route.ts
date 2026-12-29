import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { isPlatform, type Platform } from '@/lib/platforms';
import { NARRATION_STYLES, updateDb, type NarrationStyle } from '@/lib/store';
import { deleteClipFiles, postNow } from '@/lib/studio-engine';

type Body = {
  action?: 'post' | 'approve' | 'hold' | 'delete' | 'remove' | 'edit' | 'narrate' | 'character' | 'undo';
  to?: string; // undo: the status it had before your answer
  style?: string; // narrate: storyteller, making fun, love…
  platforms?: string[];
  at?: string | null; // ISO time; empty = as soon as possible (5-minute queue)
  force?: boolean; // "Post anyway" after a safety warning
  title?: string;
  description?: string;
  hashtags?: string[] | string;
};

// One clip: post / schedule it, approve, hold, delete its files, remove its record, or edit its text.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await currentUser())) return unauthorized();
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as Body | null;
  const action = body?.action;

  if (action === 'delete') {
    await deleteClipFiles([id]);
    return NextResponse.json({ ok: true });
  }

  const result = await updateDb((d) => {
    const c = d.library.find((x) => x.id === id);
    if (!c) return 'Clip not found.';
    // Single Studio clips are montage material: only montages, lyric clips and stories are posted.
    if ((action === 'post' || action === 'approve') && !c.montage && !c.song && !c.story && !c.postedTo.length) return 'Single clips aren’t posted any more — post the montages made from this video.';
    const now = new Date().toISOString();
    switch (action) {
      case 'remove':
        if (c.status !== 'deleted') return 'Delete the clip first.';
        d.library = d.library.filter((x) => x.id !== id);
        return null;
      case 'hold':
        if (c.status === 'scheduled' || c.status === 'posted' || c.status === 'deleted') return 'This clip can’t be put on hold now.';
        c.status = 'on_hold';
        c.statusAt = now;
        c.line = null;
        return null;
      case 'approve':
        if (!['confirm', 'approval', 'on_hold'].includes(c.status)) return 'This clip is already approved.';
        // You checked it: a safety warning no longer stops the posting plan.
        if (c.safety && c.safety.verdict !== 'pass') c.safety.override = true;
        c.status = 'ready';
        c.statusAt = now;
        return null;
      case 'undo': {
        // Take back a "Post it", "Approve" or "Skip" given a moment ago.
        const to = body?.to;
        if (to !== 'confirm' && to !== 'approval' && to !== 'ready' && to !== 'on_hold') return 'Nothing to undo.';
        if (!c.file || !['ready', 'on_hold', 'scheduled'].includes(c.status)) return 'Too late to undo, it is already out.';
        if (c.status === 'scheduled') {
          const posts = d.posts.filter((p) => p.clipId === c.postClipId);
          if (posts.some((p) => p.status === 'working' || p.status === 'done')) return 'Too late to undo, it is already going out.';
          d.posts = d.posts.filter((p) => p.clipId !== c.postClipId);
          c.postClipId = null;
          c.scheduledFor = null;
          c.line = null;
        }
        // The question is open again, so a safety warning counts again too.
        if (c.safety && c.safety.verdict !== 'pass' && (to === 'confirm' || to === 'approval')) c.safety.override = false;
        c.status = to;
        c.statusAt = now;
        return null;
      }
      case 'narrate': {
        // Add (or redo) the AI narrator in a style; the clip waits until it is done.
        if (['scheduled', 'posted', 'deleted'].includes(c.status) || !c.file) return 'This clip can’t be narrated now.';
        const style = (body?.style || 'auto') as NarrationStyle;
        if (!NARRATION_STYLES.includes(style)) return 'Unknown narrator style.';
        c.narrationStyle = style;
        c.narration = 'pending';
        c.narrationTries = 0;
        c.narrationAt = null;
        c.line = null;
        return null;
      }
      case 'character': {
        // Add the gamer picture to an older clip (not posted yet); the watermark moves to the bottom.
        if (!['confirm', 'approval', 'ready', 'on_hold'].includes(c.status) || !c.file) return 'This clip can’t get the character now.';
        if (c.song) return 'Song clips don’t get the character.';
        if (c.watermarked !== true) return 'Wait until the watermark is on this clip.';
        const voiced = c.narration === 'done' || c.narration === 'pending' || c.narration === 'working';
        if ((c.layout === 'pending' || c.layout === 'working') && voiced) return 'The character is being added to this clip.';
        if (c.layout === 'done' && voiced) return 'This clip already has the character.';
        // Nova is the streamer: she talks over the clip. The narrator goes first, then the face cam is made on her voice (lip-sync).
        if (!voiced) {
          c.narrationStyle = c.narrationStyle || 'auto';
          c.narration = 'pending';
          c.narrationTries = 0;
          c.narrationAt = null;
        }
        c.needsCharacter = true;
        c.layout = 'pending';
        c.layoutRedo = true;
        c.layoutTries = 0;
        c.layoutAt = undefined;
        c.line = null;
        return null;
      }
      case 'edit': {
        if (c.status === 'posted' || c.status === 'deleted') return 'This clip is already posted — its text can’t change here.';
        if (body?.title !== undefined) c.title = String(body.title).replace(/\s+/g, ' ').trim().slice(0, 100) || c.title;
        if (body?.description !== undefined) c.description = String(body.description).slice(0, 2000);
        if (body?.hashtags !== undefined) {
          const raw = Array.isArray(body.hashtags) ? body.hashtags.join(' ') : String(body.hashtags);
          const tags = raw.split(/[\s,]+/).map((h) => h.replace(/^#+/, '').replace(/[^\p{L}\p{N}_]/gu, '')).filter(Boolean).map((h) => `#${h}`);
          c.hashtags = Array.from(new Set(tags)).slice(0, 15);
        }
        return null;
      }
      case 'post': {
        const platforms = (body?.platforms?.length ? body.platforms : d.studio.platforms).filter(isPlatform) as Platform[];
        let at: number | null = null;
        if (body?.at) {
          at = Date.parse(body.at);
          if (isNaN(at) || at < Date.now() - 60_000) return 'Pick a time in the future.';
        }
        return postNow(d, c, { force: !!body?.force, at, platforms });
      }
      default:
        return 'Unknown action.';
    }
  });
  return result ? badRequest(result) : NextResponse.json({ ok: true });
}
