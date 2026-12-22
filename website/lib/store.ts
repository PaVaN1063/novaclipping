// Local data store: one JSON file at data/nova.json, video files in storage/clips/.
// Kept behind these few functions so it can be swapped for Postgres later
// without touching the pages.
import { promises as fs } from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';

import { PLATFORM_IDS, type Platform } from './platforms';
export type { Platform };
export type Mode = 'draft' | 'schedule';
export type PostStatus =
  | 'waiting_file' // batch created, video not uploaded to Nova yet
  | 'queued' // ready for the worker
  | 'held' // Instagram "draft": stays in the Nova queue, never auto-posts
  | 'needs_connection' // platform not connected yet; retried once it is
  | 'working' // worker is sending it now
  | 'done'
  | 'failed';

export type Batch = {
  id: string;
  name: string;
  caption: string;
  mode: Mode;
  platforms: Platform[];
  startAt: string | null;
  gapHours: number;
  useAi?: boolean;
  createdAt: string;
};

// What the AI wrote for one clip.
export type AiResult = {
  status: 'off' | 'pending' | 'working' | 'done' | 'failed';
  title: string | null;
  titleOptions?: string[];
  viralScore?: number | null; // 1–100, the AI's guess at how well it will do
  scoreReason?: string | null;
  description: string | null;
  hashtags: string[];
  tags: string[];
  igCaption: string | null;
  game: string | null;
  error: string | null;
  updatedAt: string | null;
};

export type Clip = {
  id: string;
  batchId: string;
  index: number;
  fileName: string;
  size: number;
  title: string;
  titleEdited?: boolean; // you typed your own title, so the AI title isn't used
  storedAs: string | null;
  filePath?: string | null; // a Studio clip: its file stays in the Studio's folder
  libraryId?: string | null;
  paidPromo?: boolean; // turn on YouTube's "includes paid promotion"
  ai?: AiResult;
  createdAt: string;
};

// Autopilot: videos dropped into the inbox folder are handled with no clicks.
export type Autopilot = {
  enabled: boolean;
  platforms: Platform[];
  mode: Mode;
  gapHours: number;
  caption: string;
};

export type Prefs = {
  deleteAfterPost: boolean; // remove Nova's copy of a video once every post of it is done
  publicUrl: string | null; // public https address of this site (Instagram downloads videos from it)
  linkKey?: string | null; // lets the Nova Studio clipping tool send clips here (x-nova-key header)
  studioUrl?: string | null; // where the Nova Studio clipping tool runs (shown inside the Studio page)
  studioSeenAt?: string | null; // last time the Studio synced with this site
  watermark?: string | null; // the Studio's watermark text, kept in step
};

// A video uploaded on the Upload page, before it's part of a batch.
export type Upload = {
  id: string;
  fileName: string;
  size: number;
  storedAs: string | null;
  ai: AiResult | null;
  createdAt: string;
};

export function emptyAi(status: AiResult['status']): AiResult {
  return { status, title: null, description: null, hashtags: [], tags: [], igCaption: null, game: null, error: null, updatedAt: null };
}

export type Post = {
  id: string;
  batchId: string;
  clipId: string;
  platform: Platform;
  mode: Mode;
  publishAt: string | null;
  status: PostStatus;
  error: string | null;
  externalId: string | null;
  externalUrl?: string | null; // link to the post on the platform
  attempts: number;
  updatedAt: string;
  notBefore?: string | null; // e.g. YouTube's daily upload allowance is used up: try again after this
};

export type Connection = { connected: boolean; account: string | null; updatedAt: string | null };

// Server-only. Never send this part to the browser.
export type YoutubeSecrets = {
  clientId: string | null;
  clientSecret: string | null;
  refreshToken: string | null;
  accessToken: string | null;
  expiresAt: number | null;
  channelId: string | null;
};

// ---- Studio: projects, clipping jobs and the clip library ------------------

export type Project = { id: string; name: string; createdAt: string };

export type JobStatus = 'waiting' | 'sending' | 'clipping' | 'done' | 'failed';
export type StudioJob = {
  id: string;
  projectId: string;
  source: { kind: 'url'; url: string } | { kind: 'file'; uploadId: string; fileName: string };
  studioJobId: string | null; // the clipping engine's own id
  status: JobStatus;
  progress: number; // 0–100
  stage: string | null; // what the engine is doing right now, in plain words
  error: string | null;
  clipCount: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  mailToken?: string | null; // links replies to this job's "clips ready" email
  mailSent?: boolean;
  targetClips?: number | null; // clips asked for (null = the engine decides, usually 3–6)
  sourceSeconds?: number | null; // length of the source video, when known (for time estimates)
  sourceTitle?: string | null; // the YouTube title, when known
  purgedAt?: string | null; // its copy on the VM was deleted from the Library
  permit?: Permit | null; // you have the rights: your own recording, a campaign, an approved creator, Creative Commons
  byNovaAi?: boolean; // started by the Nova AI agent
  helper?: { state: 'downloading' | 'done' | 'failed'; at: string; error?: string | null; tries?: number; uploadId?: string | null; fileName?: string | null } | null; // PC helper took over the download
  drive?: { fileId: string; owner: 'own' | 'others'; channel: string; category: string | null; path: string } | null; // picked from your Google Drive Raw folder
  backupFirst?: boolean; // its clips fill the backup pool before the hourly line
  narrationStyle?: NarrationStyle | null; // narrator style for this video's clips (null = the default)
  firstCreatedAt?: string | null; // when it was first added (createdAt moves on a retry)
  paused?: boolean; // a waiting video you paused: it stays in line but doesn't start
  pausedAt?: string | null;
  retries?: number;
  // Highlight montages made from this video after its clips (none when there were too few moments)
  montage?: { state: 'pending' | 'finding' | 'rendering' | 'done' | 'skipped' | 'failed' | 'retry'; total: number; made: number; moments: number; error: string | null; at: string; tries?: number } | null;
};

// Google Drive: Nova Clipping → <channel> → [category] → [My game / Others] → Raw / Clipped / Failed
export type DriveSource = {
  key: string; // "Clipdose/Gaming/My game"
  channel: string;
  category: string | null;
  owner: 'own' | 'others';
  folderId: string; // the folder holding Raw / Clipped / Failed
  rawId: string;
  clippedId: string;
  failedId: string;
  raw: number; // videos waiting in Raw (last scan)
  clipped: number;
  failed: number;
};
export type DriveFile = {
  fileId: string;
  name: string;
  size: number;
  sourceKey: string;
  state: 'downloading' | 'clipping' | 'clipped' | 'failed' | 'retry';
  jobId: string | null;
  tries: number;
  error: string | null;
  at: string;
  got?: number; // bytes downloaded so far (while downloading)
};
export type DriveState = {
  enabled: boolean;
  channels: string[]; // channel folders Nova works on (others are left alone)
  rootId: string | null;
  lastScanAt: string | null;
  lastError: string | null;
  sources: DriveSource[];
  files: DriveFile[];
  lastRunDay: string | null; // nightly pick done (India date)
  othersCursor: number; // takes turns across the "Others" folders
  emptySince: string | null; // India date the Raw folders were first found empty
  lastEmptyMailAt: string | null;
  pickHour: number; // India time hour of the nightly pick (0 = 12 AM)
};
export function defaultDrive(): DriveState {
  return { enabled: true, channels: ['Clipdose'], rootId: null, lastScanAt: null, lastError: null, sources: [], files: [], lastRunDay: null, othersCursor: 0, emptySince: null, lastEmptyMailAt: null, pickHour: 0 };
}

// Why Nova may post clips of a video someone else made.
export type Permit = { kind: 'own' | 'campaign' | 'approved' | 'cc'; label: string; campaignId?: string | null };

// ---------- Nova AI agent ----------
export type Campaign = {
  id: string;
  name: string; // e.g. "SEGA Metaphor trailer"
  platform: string; // where you joined it, e.g. "Content Rewards"
  url: string; // the campaign page (to submit your post links)
  footage: string[]; // links to the footage you may clip
  clipped: string[]; // footage links already sent for clipping
  brief: string; // rules worth remembering
  hashtags: string; // required hashtags / mentions, added to every clip
  disclosure: string; // ad disclosure put first, e.g. "#ad"
  rate: string; // what it pays, for your own reference
  overlayAt?: string | null; // a required overlay image is uploaded (data/overlays/<id>.png)
  overlayPos?: string; // full | top | bottom | center | top-left | top-right | bottom-left | bottom-right
  overlaySize?: number; // width in % of the video (not for "full")
  active: boolean;
  createdAt: string;
  cr?: CrInfo | null; // live numbers read from the Content Rewards page (daily)
};
// What Nova reads from a public Content Rewards campaign page.
export type CrRate = { platform: string; rate: number; min: number; max: number; budget?: number }; // cents: per 1K views, min / max per clip, this platform's own budget
export type CrInfo = {
  id: string;
  status: string; // active, paused, ended…
  org: string;
  budgetCents: number;
  spentCents: number;
  creators: number;
  views: number;
  rates: CrRate[];
  checkedAt: string;
  error: string | null;
  alerted: string[]; // warnings already emailed (so each goes out once)
};
export type Candidate = {
  id: string; // YouTube video id
  url: string;
  title: string;
  channel: string;
  channelId: string;
  views: number | null;
  publishedAt: string | null;
  seconds: number | null;
  kind: 'trending' | 'cc' | 'approved';
  keyword: string | null;
  subs?: number | null; // the channel's subscribers (YouTube)
  platform?: 'youtube' | 'twitch';
  thumb?: string | null;
  score: number; // 0–100: how good a clipping source it looks
  why: string;
  status: 'new' | 'clipping' | 'skipped';
  jobId: string | null;
  foundAt: string;
};
export type NovaAiLog = { at: string; kind: 'found' | 'picked' | 'posted' | 'error' | 'info'; text: string };
export type NovaAi = {
  auto: {
    enabled: boolean;
    perDay: number; // source videos it may start per day
    minScore: number;
    time: string; // "HH:MM" India time: daily research + pick
    minSubs: number; // trending videos only from channels this big (copyright-safer, more viral)
    minTwitchViews: number; // Twitch stream recordings with at least this many views (big streamers)
    allow: { campaigns: boolean; approved: boolean; cc: boolean; trending: boolean };
  };
  approved: { channelId: string; title: string; url: string }[];
  blocked: { channelId: string; title: string }[]; // never shown or clipped (e.g. they file copyright claims)
  campaigns: Campaign[];
  candidates: Candidate[];
  kwCursor: number;
  lastRunAt: string | null;
  lastRunDay: string | null;
  lastError: string | null;
  log: NovaAiLog[];
  alerted: string[]; // campaign posts already emailed
  crCheckDay: string | null; // India date of the last daily Content Rewards check
};
export function defaultNovaAi(): NovaAi {
  return {
    auto: { enabled: false, perDay: 2, minScore: 60, time: '07:00', minSubs: 2_000_000, minTwitchViews: 20_000, allow: { campaigns: true, approved: true, cc: true, trending: false } },
    approved: [], blocked: [], campaigns: [], candidates: [], kwCursor: 0,
    lastRunAt: null, lastRunDay: null, lastError: null, log: [], alerted: [], crCheckDay: null,
  };
}

// Copyright / guidelines check of one clip, made before it can be posted.
//  score 0–100 (higher = safer): 80+ pass, 50–79 warning (needs you), under 50 fail (on hold)
export type Safety = {
  status: 'pending' | 'checking' | 'done' | 'failed';
  score: number | null;
  verdict: 'pass' | 'warn' | 'fail' | null;
  guidelines: number | null; // YouTube / Instagram community guidelines (AI)
  copyright: number | null; // copyright & reused content
  reasons: string[];
  source: 'own' | 'other_youtube' | 'upload' | 'unknown' | 'permitted';
  sourceNote: string | null;
  by: string | null; // which AI checked it
  checkedAt: string | null;
  tries: number;
  override?: boolean; // you chose "Post anyway" on a warning
  // song clips: what posting it would likely do on each platform (copyright claims)
  platforms?: Partial<Record<'youtube' | 'instagram', { risk: 'low' | 'medium' | 'high'; effect: string }>>;
  heard?: string | null; // the song the check recognised
};

// Where a finished clip stands.
//  confirm   viral 70–84: asks "post this?" (one tap, or reply Confirm to the email)
//  approval  viral 50–69: waits for you to approve it
//  ready     approved, or automation off: post or schedule it yourself
//  scheduled waiting for its YouTube / Instagram time
//  posted    went out; deleted 7 days later (files only)
//  on_hold   viral under 50, or not posted within 7 days; never auto-deleted
//  deleted   files gone, the record stays until you remove it
export type LibStatus = 'confirm' | 'approval' | 'ready' | 'scheduled' | 'posted' | 'on_hold' | 'deleted';
export type LibraryClip = {
  id: string;
  projectId: string;
  jobId: string;
  studioJobId: string;
  index: number;
  title: string;
  description: string;
  hashtags: string[];
  file: string | null; // full-quality original on the VM
  preview: string | null; // small copy for watching in the browser
  size: number;
  duration: number | null;
  viralScore: number; // 0–100 when it was made
  status: LibStatus;
  statusAt: string;
  createdAt: string;
  scheduledFor: string | null;
  postedAt: string | null;
  postedTo: Platform[];
  postClipId: string | null; // the clip in the posting queue (batches)
  autoPosted: boolean;
  watermarked?: boolean; // the channel watermark is burned in (required to post)
  wmAt?: 'bottom' | 'settings'; // where the watermark was drawn (Studio clips: bottom; montages / lyric clips: the Settings position)
  safety?: Safety; // copyright / guidelines check (required to post)
  autoPending?: boolean; // 85+: posts by itself once the safety check passes
  confirmCode?: string | null; // short code for "Confirm 7F3A" email replies
  campaignId?: string | null; // made from a clipping campaign's footage
  paidPromo?: boolean; // sponsored: YouTube's paid-promotion label is turned on
  overlay?: 'pending' | 'done' | 'failed'; // the campaign's required overlay image (none needed: unset)
  layout?: 'pending' | 'working' | 'done' | 'skipped' | 'failed'; // Studio gamer layout (Gallery picture on top, gameplay below)
  layoutAt?: string;
  layoutStartedAt?: string; // when the current face cam try started (shown as "Adding… 2 min")
  layoutSecs?: number; // how long the face cam took
  layoutTries?: number;
  needsCharacter?: boolean; // a gaming clip (from your Google Drive): nothing is posted until the character is on it
  layoutError?: string | null; // why the character could not be added (last try)
  layoutPhoto?: string | null; // the Gallery picture on top of this clip
  layoutRedo?: boolean; // the character was added later (Add character): build it from the clean copy and put the watermark at the bottom
  // The posting plan: 'normal' = waits for its hourly slot, 'backup' = kept for days nothing else goes out.
  line?: 'normal' | 'backup' | null;
  lineAt?: string | null;
  // AI narrator (silent gameplay): a voice-over + word-by-word captions are added before it is checked or posted
  narration?: 'pending' | 'working' | 'done' | 'failed' | 'skipped';
  narrationStyle?: NarrationStyle | null; // asked for this clip (null = the default)
  narrationUsed?: NarrationStyle | null; // what the AI went with
  narrationScript?: string | null;
  narrationTries?: number;
  narrationAt?: string | null;
  // A highlight montage (several best moments joined, with effects + sounds) instead of one clip
  montage?: { moments: number; labels: string[] } | null;
  // An animated story episode (Stories studio): posted on story days, into its series playlist
  story?: { series: string; episode: string } | null;
  // A lyric clip from the Songs page: which song, which part (1–4) and which version (te, te-en, hi, hi-en, en…)
  song?: { songId: string; part: number; version: string; label: string; platforms?: Platform[] } | null; // platforms: this clip's own choice
  // A part of a series episode from Clean Cuts (Instagram only, posted on the weekend days in order)
  episode?: { showId: string; episodeId: string; part: number; of: number } | null;
};

export type NarrationStyle = 'auto' | 'story' | 'funny' | 'love' | 'hype' | 'mystery' | 'kids';
export const NARRATION_STYLES: NarrationStyle[] = ['auto', 'story', 'funny', 'love', 'hype', 'mystery', 'kids'];
export type NarrationPrefs = {
  when: 'silent' | 'always' | 'off'; // silent = only clips with (almost) no talking
  style: NarrationStyle;
  voice: string; // Nova voice: priya | ananya | meera (Indian English girl)
  gameVolume: number; // game sound under the voice, 0–1
  captions: boolean;
  since: string | null; // clips made after this get narrated (older ones are left alone)
};
export function defaultNarration(): NarrationPrefs {
  return { when: 'silent', style: 'auto', voice: 'priya', gameVolume: 0.3, captions: true, since: null };
}

// Daily posting plan (India time, lib/planner.ts): postsPerDay posts a day (1 by default) at the
// best times for Indian viewers, on YouTube + Instagram. Each post is the best ready story,
// montage or lyric clip — stories on storyDays, montages and songs taking turns on the others.
// (startHour … mailedDay are from the old hourly plan and no longer used.)
export type PlanSlot = {
  key: string; // "2026-12-02 19:30" (India time)
  at: string;
  kind: 'normal' | 'backup' | 'empty' | 'montage' | 'song' | 'story';
  libraryId: string | null;
  postClipId: string | null;
  title: string | null;
  result: 'pending' | 'posted' | 'failed' | 'none';
  note: string | null;
};
export type PostPlan = {
  enabled: boolean;
  platforms: Platform[];
  startHour: number; // first slot, e.g. 9 = 9 AM
  endHour: number; // last slot, e.g. 21 = 9 PM
  backupMax: number; // backups kept at most
  backupPerDay: number; // spare clips moved into the backups each day (when there are plenty)
  backupGapHours: number;
  minScore: number; // clips under this viral score are not posted by themselves
  lastSlot: string | null;
  lastBackupAt: string | null;
  needBackup: boolean; // a normal post failed: send a backup at the next chance
  mode: 'normal' | 'backup';
  modeSince: string | null;
  mailedDay: string | null; // "backups are going out" email (once a day)
  slots: PlanSlot[];
  postsPerDay?: number; // 1–4 posts a day per platform (default 1)
  storyDays?: number[]; // days for animated stories (0 = Sunday … 6); default Mon, Wed, Fri
};
export function defaultPlan(): PostPlan {
  return {
    enabled: true, platforms: ['youtube', 'instagram'], startHour: 9, endHour: 21, backupMax: 12, backupPerDay: 3,
    backupGapHours: 2, minScore: 50, lastSlot: null, lastBackupAt: null, needBackup: false, mode: 'normal', modeSince: null,
    mailedDay: null, slots: [], postsPerDay: 1, storyDays: [0, 1, 2, 3, 4, 5, 6],
  };
}

// Content ideas from the ideas agent (trending research + AI).
export type IdeaRef = { title: string; url: string; channel: string; views: number | null; publishedAt: string | null };
export type Idea = {
  title: string;
  hook: string;
  why: string;
  format: string; // e.g. "30–45 s Short, start on the fail moment"
  findFootage: string; // what to search / record to make it
  score: number; // how likely it is to do well, 1–100
  refs: IdeaRef[];
  keyword?: string | null; // which keyword (game / movie / topic) it is for
};
export type IdeaRun = { id: string; createdAt: string; slot: 'morning' | 'afternoon' | 'evening' | 'night' | 'manual'; at?: string | null; ideas: Idea[]; trending: IdeaRef[]; by: string | null; mailed: boolean };
export type AgentPrefs = {
  niche: string; // what the channel is about, used for ideas
  region: string; // trending region, e.g. IN
  morning: boolean; // (old setting, replaced by times)
  evening: boolean;
  times: string[]; // "HH:MM" India time: when ideas are emailed (empty = off)
  kwCursor?: number; // rotates which keywords each run researches
};

// Keywords the ideas agent researches: games, movies, anything else.
export type KeywordCategory = 'games' | 'movies' | 'other';
export type Keyword = {
  id: string;
  category: KeywordCategory;
  name: string; // e.g. "GTA 6"
  terms: string; // extra words to search / focus on, e.g. "trailer, Lucia, Vice City"
  story: boolean; // story-mode / narrative content (cutscenes, missions, endings)
  active: boolean; // researched by the ideas agent
  createdAt: string;
};

export function defaultKeywords(): Keyword[] {
  const at = new Date().toISOString();
  // Fixed ids, so they stay the same until the list is first saved.
  const g = (name: string, terms: string, story: boolean): Keyword => ({ id: 'kw-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), category: 'games', name, terms, story, active: true, createdAt: at });
  return [
    g('GTA 6', 'trailer, Vice City, Lucia, leaks, release', true),
    g('Red Dead Redemption 2', 'Arthur Morgan, story moments, hidden details', true),
    g('Forza Horizon', 'drifts, crashes, supercars, races', false),
    g("Marvel's Spider-Man 2", 'web swinging, boss fights, Venom, story', true),
    g('God of War Ragnarök', 'Kratos, Atreus, boss fights, story', true),
    g('The Last of Us Part II', 'story, emotional scenes, stealth', true),
    g('Cyberpunk 2077', 'Phantom Liberty, Night City, story choices', true),
    g('Ghost of Yōtei', 'katana duels, open world, story', true),
    g('Minecraft', 'builds, funny moments, hardcore', false),
  ];
}

export type StudioPrefs = {
  autoPost: boolean; // 85+ goes out by itself (once the safety check passes)
  platforms: Platform[]; // where approved / auto clips go
  gapHours: number; // space between posts
  maxParallel: number; // clipping projects at the same time
  storageLimitGb: number;
  lastReminderAt: string | null; // the "delete old posted clips?" dialog
  lastStorageMailAt: string | null;
  storageFull: boolean;
  clipsPerVideo?: number | null; // default clips per video (null = auto)
};

export type Db = {
  version: 1;
  projects: Project[];
  jobs: StudioJob[];
  library: LibraryClip[];
  studio: StudioPrefs;
  plan: PostPlan;
  drive: DriveState;
  narration: NarrationPrefs;
  ideas: IdeaRun[];
  agent: AgentPrefs;
  keywords: Keyword[];
  novaAi: NovaAi;
  mailbox: { processed: string[]; lastCheckAt: string | null; lastError: string | null };
  batches: Batch[];
  clips: Clip[];
  posts: Post[];
  uploads: Upload[];
  autopilot: Autopilot;
  prefs: Prefs;
  connections: Record<Platform, Connection>;
  secrets: {
    youtube: YoutubeSecrets;
    // host: 'ig' = Instagram login token (graph.instagram.com, renewed every 60 days);
    //       'fb' = Unified login system-user token (graph.facebook.com, does not expire)
    instagram: { token: string | null; userId: string | null; savedAt: number | null; expiresAt: number | null; host?: 'ig' | 'fb' };
    gemini: { apiKey: string | null; model: string | null; updatedAt?: string | null };
    mail: { user: string | null; appPassword: string | null; savedAt: string | null };
    twitch: { clientId: string | null; clientSecret: string | null; savedAt: string | null };
    // Google Drive service account (robot account the Nova Clipping folder is shared with)
    drive: { clientEmail: string | null; privateKey: string | null; projectId: string | null; savedAt: string | null };
  };
  // The PC helper: downloads YouTube videos the VM is blocked from, on your own PC.
  helper: { tokenHash: string | null; createdAt: string | null; lastSeenAt: string | null; lastError: string | null; done: number };
  wmHereFixed?: boolean; // montages / lyric clips that gave up on the watermark get it again
  adTitlesFixed?: boolean; // "#ad" was taken out of the titles of clips made before
  montageSince?: string | null; // videos finished after this get montages (older ones are left alone)
  songs?: Song[];
  shows?: SeriesShow[]; // Clean Cuts: series found in Drive (Series / <show> / Raw)
  episodes?: SeriesEpisode[];
  series?: SeriesState;
  songsDrive?: { lastScanAt: string | null; lastError: string | null };
  songsAutoPost?: boolean; // Songs page: post each new lyric clip as soon as it's made (first version of a part)
  songsAutoRisk?: 'low' | 'medium'; // auto-post only when the check expects at most this: low = no claim, medium = a claim but not a block
  storyDaily?: boolean; // stories were set to go out every day, once (Dec 2026)
  cleanCutsRemoved?: boolean; // Clean Cuts' episode parts + storage were deleted (Dec 2026)
  pauses?: { studio?: boolean; songs?: boolean }; // Settings → Clipping switches (Clean Cuts uses series.clipping)
  songsSound?: SongSound; // Songs page: echo / reverb on the song's audio in lyric clips (off by default)
  songsPlatforms?: Platform[]; // Songs page: where lyric clips go unless a clip has its own choice (Instagram only by default)
  songIdeas?: SongIdea[]; // Songs page: songs Nova suggests to clip (free to reuse: Creative Commons / NCS)
  songIdeasCfg?: SongIdeasCfg;
};

// ---------- Songs page: daily song suggestions (only songs the uploader lets you reuse) --------------
export type SongIdea = {
  id: string;
  videoId: string;
  url: string;
  title: string; // the YouTube video title
  song: string; // the song's name
  artist: string;
  channel: string;
  language: string; // code: en, te, hi …
  languageName: string;
  licence: 'cc-by' | 'ncs';
  licenceLabel: string;
  credit: string; // goes into the clip descriptions
  why: string;
  views: number | null;
  duration: number | null;
  day: string; // India date it was suggested
  createdAt: string;
  status: 'new' | 'got' | 'dismissed';
};
export type SongIdeasCfg = {
  languages: { code: string; name: string }[];
  perDay: number;
  lastDay: string | null; // India date of the last daily run
  lastRunAt: string | null;
  lastError: string | null;
  lastBy: string | null;
};
export const defaultSongIdeasCfg = (): SongIdeasCfg => ({
  languages: [{ code: 'en', name: 'English' }, { code: 'te', name: 'Telugu' }, { code: 'hi', name: 'Hindi' }],
  perDay: 6, lastDay: null, lastRunAt: null, lastError: null, lastBy: null,
});

// ---------- Songs page: lyric clips from full video songs ----------------------------------
/** The sound of the song in lyric clips: off = as it is, or an echo / reverb mix (lib/lyric-render.ts). */
export type SongSound = 'off' | 'echo' | 'reverb' | 'hall' | 'dreamy';
export const SONG_SOUNDS: SongSound[] = ['off', 'echo', 'reverb', 'hall', 'dreamy'];
export type SongMood = 'love' | 'sad' | 'mass' | 'party' | 'melody' | 'devotional' | 'happy';
export const SONG_MOODS: SongMood[] = ['love', 'sad', 'mass', 'party', 'melody', 'devotional', 'happy'];
/** One sung line: native = the song's own script (Telugu, Hindi…), roman = in English letters (Tinglish, Hinglish). */
export type SongLine = { start: number; end: number; native: string; roman: string; section?: 'verse' | 'chorus' | 'hook' | 'bridge' };
/** One clip-sized part of the song (≤ 60 s): lines first..last. */
export type SongPart = { n: number; first: number; last: number; start: number; end: number; score: number };
export type Song = {
  id: string;
  name: string; // file name or what you typed
  from: 'drive' | 'upload';
  driveFileId: string | null;
  channel: string | null;
  uploadId: string | null;
  file: string | null; // the copy on the VM (deleted as soon as the clips are made)
  hasVideo: boolean;
  duration: number | null;
  state: 'waiting' | 'downloading' | 'listening' | 'making' | 'done' | 'failed' | 'removed';
  step: string | null;
  title: string | null; // the song's name as Gemini heard it
  movie: string | null;
  language: string | null; // te, hi, en or another code
  languageName: string | null;
  mood: SongMood | null;
  style: string | null; // the look Nova picked for this mood
  lines: SongLine[];
  parts: SongPart[];
  made: number;
  total: number;
  redo: number[]; // parts to make again after you fixed their lyrics
  tries: number;
  error: string | null;
  createdAt: string;
  startedAt?: string | null; // when Nova started on it (this try)
  doneAt: string | null;
  movedAt?: string | null; // its Drive file was moved out of Raw (to Clipped or Failed); back in Raw = a new song
  driveLeft?: boolean; // clips are made but Nova could not delete the Drive file (it was moved to Clipped for you to delete)
  driveDeleted?: boolean; // the Drive file was deleted for good after clipping
  at: string;
};

// ---------- Clean Cuts: series episodes → parts of up to 15 min, posted on the weekend ------------
export type SeriesShow = { id: string; name: string; channel: string; folderId: string; rawId: string; clippedId: string; failedId: string; createdAt: string; thumb?: ShowThumb };
// The show's thumbnail: one base picture; Nova writes "Episode N Part M" on it (see lib/thumbs.ts).
export type ShowThumb = {
  state: 'none' | 'pending' | 'approved' | 'rejected'; // pending = waiting for your Approve / Try again / Reject
  base: boolean; // a base picture is uploaded
  variant: number; // which look (Try again changes it)
  askedAt: string | null; // when you were asked (no answer in time = approved)
  baseAt: string | null;
  decidedBy: 'you' | 'auto' | null;
};
export type SeriesEpisode = {
  id: string;
  showId: string;
  name: string; // file name without the extension
  folder: string; // the folder path inside Raw ("" = straight in Raw)
  number: number | null; // episode number from the name, when it has one
  driveFileId: string;
  driveParentId: string;
  state: 'waiting' | 'downloading' | 'finding' | 'cutting' | 'done' | 'failed';
  step: string | null;
  error: string | null;
  tries: number;
  file: string | null; // the downloaded copy (deleted once its parts are made)
  duration: number | null;
  removed: { start: number; end: number; what: string }[]; // intro, recap, credits that were cut out
  parts: number;
  createdAt: string;
  startedAt: string | null;
  doneAt: string | null;
  at: string;
};
export type SeriesState = {
  clipping: boolean; // main switch: take new episodes and cut them (only while the VM is idle)
  posting: boolean; // weekend posting
  startFrom: string; // first posting day (YYYY-MM-DD, India time)
  days: number[]; // posting days (0 = Sunday … 6 = Saturday)
  perDay: number; // posts per posting day
  startHour: number; // first post (India time)
  endHour: number; // last post
  scheduledDays: string[]; // days whose posts are already scheduled
  lastScanAt: string | null;
  lastError: string | null;
  mailed: string[]; // part clips you were already emailed about (copyright risk)
};
/** Posting from the Friday of next week, Fri–Sun, 10 posts a day between 10 AM and 10 PM. */
export function defaultSeries(now = new Date()): SeriesState {
  const ist = new Date(now.getTime() + 5.5 * 3600_000);
  const dow = ist.getUTCDay();
  const toNextMonday = ((8 - dow) % 7) || 7;
  const friday = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + toNextMonday + 4));
  return {
    clipping: true, posting: true, startFrom: friday.toISOString().slice(0, 10), days: [5, 6, 0], perDay: 10, startHour: 10, endHour: 22,
    scheduledDays: [], lastScanAt: null, lastError: null, mailed: [],
  };
}

/** Where a lyric clip goes: its own choice, else the Songs page choice (Instagram only by default). */
export function songPlatforms(d: Db, c: LibraryClip): Platform[] {
  const p = c.song?.platforms ?? d.songsPlatforms ?? ['instagram'];
  return p.filter((x) => PLATFORM_IDS.includes(x));
}

export const DATA_DIR = path.join(process.cwd(), 'data');
export const STORAGE_DIR = path.join(process.cwd(), 'storage', 'clips');
// Autopilot watches this folder. Point your clipping tool's output here.
export const INBOX_DIR = process.env.NOVA_INBOX_DIR || path.join(process.cwd(), 'inbox');
const FILE = path.join(DATA_DIR, 'nova.json');

function empty(): Db {
  const off: Connection = { connected: false, account: null, updatedAt: null };
  return {
    version: 1,
    batches: [],
    clips: [],
    posts: [],
    uploads: [],
    projects: [],
    jobs: [],
    library: [],
    plan: defaultPlan(),
    drive: defaultDrive(),
    narration: defaultNarration(),
    ideas: [],
    keywords: defaultKeywords(),
    novaAi: defaultNovaAi(),
    agent: { niche: 'Gaming Shorts: funny, clutch and story moments from popular games (e.g. Spider-Man 2)', region: 'IN', morning: true, evening: true, times: ['08:00', '18:00'] },
    mailbox: { processed: [], lastCheckAt: null, lastError: null },
    studio: { autoPost: true, platforms: ['youtube'], gapHours: 3, maxParallel: 2, storageLimitGb: 140, lastReminderAt: null, lastStorageMailAt: null, storageFull: false },
    autopilot: { enabled: false, platforms: ['youtube'], mode: 'schedule', gapHours: 3, caption: '' },
    prefs: { deleteAfterPost: false, publicUrl: null },
    connections: Object.fromEntries(PLATFORM_IDS.map((id) => [id, { ...off }])) as Record<Platform, Connection>,
    secrets: {
      youtube: { clientId: null, clientSecret: null, refreshToken: null, accessToken: null, expiresAt: null, channelId: null },
      instagram: { token: null, userId: null, savedAt: null, expiresAt: null },
      gemini: { apiKey: null, model: null },
      mail: { user: null, appPassword: null, savedAt: null },
      twitch: { clientId: null, clientSecret: null, savedAt: null },
      drive: { clientEmail: null, privateKey: null, projectId: null, savedAt: null },
    },
    helper: { tokenHash: null, createdAt: null, lastSeenAt: null, lastError: null, done: 0 },
  };
}

export const newId = () => randomUUID().replace(/-/g, '').slice(0, 16);

// One lock for the whole process (shared across Next's bundles via globalThis),
// so writes never overlap.
type G = { __novaLock?: Promise<unknown> };
const g = globalThis as unknown as G;

async function load(): Promise<Db> {
  try {
    const raw = await fs.readFile(FILE, 'utf8');
    const db = JSON.parse(raw) as Partial<Db>;
    const base = empty();
    return {
      ...base,
      ...db,
      version: 1,
      connections: { ...base.connections, ...(db.connections || {}) },
      autopilot: { ...base.autopilot, ...(db.autopilot || {}) },
      prefs: { ...base.prefs, ...(db.prefs || {}) },
      studio: { ...base.studio, ...(db.studio || {}) },
      plan: { ...base.plan, ...(db.plan || {}) },
      drive: { ...base.drive, ...(db.drive || {}) },
      narration: { ...base.narration, ...(db.narration || {}) },
      agent: { ...base.agent, ...(db.agent || {}) },
      mailbox: { ...base.mailbox, ...(db.mailbox || {}) },
      ideas: db.ideas || [],
      keywords: Array.isArray(db.keywords) ? db.keywords : defaultKeywords(),
      novaAi: { ...defaultNovaAi(), ...(db.novaAi || {}), auto: { ...defaultNovaAi().auto, ...(db.novaAi?.auto || {}), allow: { ...defaultNovaAi().auto.allow, ...(db.novaAi?.auto?.allow || {}) } } },
      secrets: {
        youtube: { ...base.secrets.youtube, ...(db.secrets?.youtube || {}) },
        instagram: { ...base.secrets.instagram, ...(db.secrets?.instagram || {}) },
        gemini: { ...base.secrets.gemini, ...(db.secrets?.gemini || {}) },
        mail: { ...base.secrets.mail, ...(db.secrets?.mail || {}) },
        twitch: { ...base.secrets.twitch, ...(db.secrets?.twitch || {}) },
        drive: { ...base.secrets.drive, ...(db.secrets?.drive || {}) },
      },
      helper: { ...base.helper, ...(db.helper || {}) },
    } as Db;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return empty();
    throw e;
  }
}

async function save(db: Db) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const text = JSON.stringify(db, null, 2);
  const tmp = FILE + '.tmp';
  await fs.writeFile(tmp, text, 'utf8');
  try {
    await fs.rename(tmp, FILE);
  } catch {
    // Windows can refuse the swap if something has the file open; write directly instead.
    await fs.writeFile(FILE, text, 'utf8');
  }
}

// Keys never leave the engine: a copy for pages shows only whether each one is set.
export function withoutSecrets(db: Db): Db {
  const mark = (v: unknown) => (v ? 'set' : null);
  const y = db.secrets.youtube;
  const i = db.secrets.instagram;
  const gm = db.secrets.gemini;
  return {
    ...db,
    prefs: { ...db.prefs, linkKey: db.prefs.linkKey ? 'set' : null },
    secrets: {
      youtube: { ...y, clientSecret: mark(y.clientSecret), refreshToken: mark(y.refreshToken), accessToken: mark(y.accessToken) },
      instagram: { ...i, token: mark(i.token) },
      gemini: { ...gm, apiKey: mark(gm.apiKey) },
      mail: { ...db.secrets.mail, appPassword: mark(db.secrets.mail.appPassword) },
      twitch: { ...db.secrets.twitch, clientSecret: mark(db.secrets.twitch.clientSecret) },
      drive: { ...db.secrets.drive, privateKey: mark(db.secrets.drive.privateKey) },
    },
    // file locations on the VM stay on the VM
    library: db.library.map((c) => ({ ...c, file: c.file ? 'set' : null, preview: c.preview ? 'set' : null })),
  } as Db;
}

async function fromEngine(): Promise<Db> {
  const { ENGINE_SECRET, ENGINE_URL } = await import('./role');
  const r = await fetch(`${ENGINE_URL}/api/engine/db`, { headers: { 'x-engine-key': ENGINE_SECRET }, cache: 'no-store' });
  if (!r.ok) throw new Error(`The Nova Clipping engine answered ${r.status}`);
  return (await r.json()) as Db;
}

export async function readDb(): Promise<Db> {
  if (process.env.NOVA_ROLE === 'web') return fromEngine();
  await (g.__novaLock ?? Promise.resolve()).catch(() => {});
  return load();
}

export function updateDb<T>(fn: (db: Db) => T | Promise<T>): Promise<T> {
  if (process.env.NOVA_ROLE === 'web') return Promise.reject(new Error('The website copy on Netlify keeps no data; this runs on the engine.'));
  const run = (g.__novaLock ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      const db = await load();
      const out = await fn(db);
      await save(db);
      return out;
    });
  g.__novaLock = run.catch(() => {});
  return run;
}
