/* eslint-disable react/no-unescaped-entities */
import InfoTip from "@/components/InfoTip";
import ManualShell from "./ManualShell";

const SECTIONS = [
  { id: "overview", title: "Overview" },
  { id: "getting-started", title: "Getting started" },
  { id: "accounts", title: "Accounts & Profile" },
  { id: "tts", title: "Create Speech" },
  { id: "speech-bg", title: "Add Music & Sounds" },
  { id: "quality", title: "Improve Quality" },
  { id: "trimming", title: "Edit Video" },
  { id: "cut", title: "Cut Segment" },
  { id: "photos", title: "Photos → Video" },
  { id: "captions", title: "Add Captions" },
  { id: "publish", title: "Ready to Post" },
  { id: "quality-guide", title: "Quality Guide" },
  { id: "history", title: "My Files" },
  { id: "files-limits", title: "File Types & Limits" },
  { id: "troubleshooting", title: "Tips & Fixes" },
  { id: "faq", title: "FAQ" },
  { id: "updates", title: "What's New" },
];

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24 space-y-3 rounded-xl border bg-white p-4 sm:p-5 shadow-sm">
      <h2 className="text-lg sm:text-xl font-bold text-gray-900">{title}</h2>
      <div className="space-y-3 text-sm sm:text-[15px] text-gray-700 leading-relaxed">{children}</div>
    </section>
  );
}

function Li({ children }: { children: React.ReactNode }) {
  return <li className="ml-5 list-disc">{children}</li>;
}

function Sub({ children }: { children: React.ReactNode }) {
  return <h3 className="mt-2 font-semibold text-gray-900">{children}</h3>;
}

export default function InstructionManualPage() {
  return (
    <ManualShell sections={SECTIONS}>
      <Section id="overview" title="Overview">
        <p>
          Speech and video in a few steps, all in one browser app.{" "}
          <InfoTip text="Create speech, mix sounds, edit video, add captions, then prepare files." label="Overview details" />
        </p>
        <ul className="space-y-1.5">
          <Li><b>Create Speech</b> — turn text into natural audio in English or Swahili.</Li>
          <Li><b>Add Music & Sounds</b> — mix your voice with background music or ambient sound.</Li>
          <Li><b>Improve Quality</b> — clean up one photo or video before editing.</Li>
          <Li><b>Edit Video</b> — trim clips, add gentle zoom, stitch, attach audio, add a Reels hook.</Li>
          <Li><b>Photos → Video</b> — arrange pictures in your own order into an animated MP4.</Li>
          <Li><b>Add Captions</b> — burn word-by-word karaoke captions and an opening hook into a video.</Li>
          <Li><b>Ready to Post</b> — design a thumbnail and three 9:16 Reels/Shorts from your final video.</Li>
          <Li><b>My Files</b> — saved videos grouped by type.</Li>
        </ul>
        <p className="text-gray-600">
          A common order: <b>Create Speech → Add Music & Sounds → Improve Quality → Edit Video → Add Captions → Ready to Post</b>.
        </p>
      </Section>

      <Section id="getting-started" title="Getting started">
        <ul className="space-y-1.5">
          <Li>Use the <b>left menu</b> (<b>Menu</b> on phones) to open a tool.</Li>
          <Li>Public pages: Home, this manual, Login, Signup, Reset password. All creation tools require sign-in.</Li>
          <Li>Saved files live in <b>My Files</b>; speech and mixes stay inside the audio tools.</Li>
          <Li>Where you see a dashed drop zone, you can <b>drop a file</b> or <b>click/press Enter</b> to browse.</Li>
          <Li>The first action may be slow while the service wakes up; a "waking up" indicator shows progress.</Li>
          <Li>Download finished files to keep them — the saved list is per browser/device.</Li>
        </ul>
      </Section>

      <Section id="accounts" title="Accounts & Profile">
        <ul className="space-y-1.5">
          <Li><b>Sign up</b> with email and password, then log in. Feature pages require an active session.</Li>
          <Li><b>Profile</b> (sidebar footer) lets you view your email, add an optional name, phone number and avatar, and change your password.</Li>
          <Li>Password changes revoke older sessions and return a fresh token for the current session.</Li>
          <Li><b>Avatars</b> are center-cropped to 256×256 and capped at 300 KB; drop an image onto the avatar card or choose a file (up to 5 MB).</Li>
          <Li>Password reset: request a token, then confirm with a new password. Tokens can be exposed locally for testing.</Li>
          <Li>Home shows a live count of registered accounts (aggregate only).</Li>
        </ul>
      </Section>

      <Section id="tts" title="Create Speech">
        <p>Turn written text into natural-sounding audio.</p>
        <Sub>Steps</Sub>
        <ul className="space-y-1.5">
          <Li><b>Language:</b> English or Swahili.</Li>
          <Li><b>Voice sample (optional):</b> 10–15s of clear speech — drop the file onto the dashed zone or record inline. Supported voices clone that sample.</Li>
          <Li><b>Voice:</b> clone (uses your sample), preset, or online voice (Azure, ElevenLabs, Cartesia).</Li>
          <Li><b>Project name:</b> label used in saved file names.</Li>
          <Li><b>Speaking pace:</b> Slower / Natural / Faster. Slower adds pauses; Faster compresses delivery.</Li>
          <Li><b>Text:</b> type or paste, then click <b>Create speech</b>.</Li>
        </ul>
        <Sub>Tips</Sub>
        <ul className="space-y-1.5">
          <Li>Punctuation sets pauses: full stops, commas and paragraph breaks control pacing; keep sentences under ~15 words.</Li>
          <Li>Swahili: spell out numbers and end every sentence with a period — missing full stops cause run-on reading.</Li>
          <Li>Every click makes a fresh take; preview or download any take. Finished audio carries a <b>Cut segment →</b> link into the Cut page.</Li>
          <Li>Engines: Kyutai (EN clone), AfriSpeech (EN African accent), Msingi/MMS (SW), Azure (SW natural), ElevenLabs, Cartesia (online).</Li>
        </ul>
      </Section>

      <Section id="speech-bg" title="Add Music & Sounds">
        <p>Combine your voice with background music or ambient sounds into one audio file.</p>
        <ul className="space-y-1.5">
          <Li><b>Voice (main):</b> your recording; the final length usually follows this track.</Li>
          <Li><b>Background sound (optional):</b> ambience like nature or crowd sounds.</Li>
          <Li><b>Music:</b> auto-lowered (ducked) while speaking for clarity.</Li>
          <Li><b>Join audio:</b> concatenate 2–20 files in order with optional gaps/crossfades — drop files onto the dashed zone (or click to browse), then drag a row to reorder it (or use Arrow Up/Down on the handle).</Li>
          <Li><b>Transform:</b> change speed (0.25–4×) or volume of any saved audio.</Li>
          <Li><b>SFX:</b> generate short local sound effects for transitions.</Li>
          <Li>Save layers, then <b>Mix & export</b>. Saved audio can be reused.</Li>
        </ul>
      </Section>

      <Section id="quality" title="Improve Quality">
        <p>One hub for a single photo or video. Steps always run in order: denoise → sharpen → upscale → colour correct. Video can be stabilized first.</p>
        <ul className="space-y-1.5">
          <Li><b>Drop a file:</b> drag an image or video onto the dashed zone (or use the file picker).</Li>
        </ul>
        <Sub>Image</Sub>
        <ul className="space-y-1.5">
          <Li><b>Formats:</b> PNG, JPG, WebP (up to 25 MB).</Li>
          <Li><b>Presets:</b> Natural, Portrait, Text.</Li>
          <Li><b>Controls:</b> denoise strength, sharpen amount, upscale (1×/2×/4×), contrast boost, auto white balance, output format (same/JPG/PNG/WebP).</Li>
        </ul>
        <Sub>Video</Sub>
        <ul className="space-y-1.5">
          <Li><b>Formats:</b> MP4, MOV, WebM.</Li>
          <Li><b>Presets:</b> Social, Low-light, Screen, Animation, Old & shaky.</Li>
          <Li><b>Controls:</b> stabilize, denoise, sharpen, upscale (1×/2×/4×), colour strength, normalize audio loudness.</Li>
        </ul>
        <Sub>Engine & jobs</Sub>
        <ul className="space-y-1.5">
          <Li><b>Fast:</b> OpenCV (images) / FFmpeg filters (video).</Li>
          <Li><b>Pro (optional):</b> AI upscaling only when the server has the optional model and weights; otherwise falls back to Fast.</Li>
          <Li>Large files and Pro requests are queued automatically; progress and cancellation are shown.</Li>
          <Li>The improved file is added to <b>My Files</b> under Improved Quality and can be downloaded.</Li>
        </ul>
      </Section>

      <Section id="trimming" title="Edit Video">
        <p>Prepare your video clips and attach your audio.</p>
        <ul className="space-y-1.5">
          <Li><b>Add clips:</b> drop one or more video clips onto the dashed zone (or click to browse); drag a table row to reorder how they are stitched (or use Arrow Up/Down on the handle).</Li>
          <Li><b>Trim ends:</b> cut clip tails (useful for AI-generated clips).</Li>
          <Li><b>Platform:</b> Reels/Shorts (9:16), Feed (1:1) or YouTube (16:9) sets the shape.</Li>
          <Li><b>Transitions & sounds:</b> cut style and optional local SFX generated at each cut.</Li>
          <Li><b>Local overlay:</b> add your own image badge (PNG/JPG/WebP).</Li>
          <Li><b>Audio:</b> uploaded file or a saved speech/mix result; clips' own audio can be kept.</Li>
          <Li><b>Reels hook:</b> add a short opening line (top/middle/bottom, 1–15s) burned into the MP4.</Li>
          <Li><b>Upscale 2K / loudness normalization</b> optional on export.</Li>
          <Li>Process, then download or reuse the result in the next steps.</Li>
        </ul>
      </Section>

      <Section id="cut" title="Cut Segment">
        <p>Remove a time interval from a video or audio file and keep the rest.</p>
        <ul className="space-y-1.5">
          <Li><b>Video:</b> drop MP4/MOV/WebM files (or pick a saved video); <b>Audio:</b> drop audio files or pick saved speech/mix audio.</Li>
          <Li><b>Drag &amp; drop:</b> drop one or more files onto the dashed zone (or click to browse) to build a queue, then drag rows to reorder them (or use Arrow Up/Down on the handle).</Li>
          <Li><b>Batch queue:</b> the same remove-from/remove-to interval is applied to every queued file, processed one after another, with a per-file result.</Li>
          <Li>Each remaining piece is previewed and saved to My Files under Cut Segments.</Li>
          <Li><b>Handoff:</b> finished videos/audio on other pages have a <b>Cut segment →</b> link that prefills the saved key here.</Li>
          <Li>Use the quick-pick buttons for common 5-second removals, or type exact times.</Li>
        </ul>
      </Section>

      <Section id="photos" title="Photos → Video">
        <p>Turn a set of pictures into one animated video.</p>
        <ul className="space-y-1.5">
          <Li><b>Pictures:</b> PNG, JPG, WebP; up to 500.</Li>
          <Li><b>Order:</b> drag cards or use ▲/▼; export follows the shown order exactly.</Li>
          <Li><b>Timing:</b> seconds per picture, adjustable per picture.</Li>
          <Li><b>Motion:</b> zoom in/out, pan left/right, or still.</Li>
          <Li><b>Platform shape & transition:</b> use Facebook Reels setup for vertical full-quality output.</Li>
          <Li><b>Reels hook text:</b> short opening line with placement and duration, using the shared caption style.</Li>
          <Li><b>Typography:</b> shared text style (font, colour, size) for the hook.</Li>
          <Li><b>Audio:</b> silent, uploaded, or saved speech/mix; video loops to match audio length.</Li>
          <Li><b>Large sets:</b> render in the background with progress; over 12 pictures always queue. Quick preview available.</Li>
        </ul>
      </Section>

      <Section id="captions" title="Add Captions">
        <p>Captions come from your script — audio is not transcribed automatically.</p>
        <ul className="space-y-1.5">
          <Li><b>Video:</b> upload or pick a saved file — or use <b>Fresh (1-pass)</b> to build one from clips.</Li>
          <Li><b>Clips (Fresh mode):</b> drop MP4/MOV/WebM/MKV files onto the dashed zone (or click to browse); drag a table row to reorder how the clips are joined (or use Arrow Up/Down on the handle).</Li>
          <Li><b>Script:</b> paste the exact spoken words; load a saved script; timings are estimated from script + duration.</Li>
          <Li><b>Timing:</b> intro delay, voice duration, words per chunk.</Li>
          <Li><b>Opening hook (optional):</b> short line, duration, top/middle/bottom; uses the shared caption style.</Li>
          <Li><b>Lower third (optional):</b> speaker/location/topic labels near the bottom.</Li>
          <Li><b>Preview first:</b> check timing table and hook line, then burn captions into the MP4.</Li>
          <Li><b>ASS sidecar:</b> soft subtitles (.ass) can be downloaded alongside the video.</Li>
        </ul>
      </Section>

      <Section id="publish" title="Ready to Post">
        <p>Create a thumbnail and three 9:16 vertical clips for Facebook Reels, Instagram Reels, TikTok and YouTube Shorts from your finished video.</p>
        <ul className="space-y-1.5">
          <Li><b>Final video:</b> pick from saved files, or upload — drop MP4/MOV/WebM/MKV onto the dashed zone (or click to browse).</Li>
          <Li><b>Thumbnail:</b> customize the main text (up to 3 words) and style, then preview or create (1280×720).</Li>
          <Li><b>Reels/Shorts:</b> each 1080×1920 clip gets a hook banner for its first 5 seconds.</Li>
          <Li><b>Options:</b> clip length, start times, phases, upscale 2K, loudness normalization, text style, lower third.</Li>
          <Li>Download the files you need, or save the package to <b>My Files</b>. The master film carries a <b>Cut segment →</b> link into the Cut page.</Li>
        </ul>
      </Section>

      <Section id="quality-guide" title="Quality Guide">
        <p>
          Social apps compress uploads. Use the <b>Quality Guide</b> page to pick the correct export size and upload checklist for Facebook, Instagram, or YouTube.
        </p>
        <ul className="space-y-1.5">
          <Li><b>Video:</b> 1080p or 4K target (upscaled), source/30fps, H.264 MP4, high bitrate, AAC audio.</Li>
          <Li><b>Reels / Shorts:</b> 1080×1920 vertical, uploaded over WiFi.</Li>
          <Li><b>Facebook:</b> Upload Videos in HD = ON.</Li>
          <Li><b>Instagram:</b> Upload at Highest Quality = ON; no extra edits inside the app.</Li>
          <Li><b>YouTube:</b> Studio on a computer, Always HD; 4K only when the source supports it.</Li>
        </ul>
      </Section>

      <Section id="history" title="My Files">
        <p>Saved videos on this device, grouped by type (edited, captioned, thumbnails, packages, improved quality, animations).</p>
        <ul className="space-y-1.5">
          <Li>Preview, open, download or remove items.</Li>
          <Li>Speech and mixes stay inside the audio tools (not in My Files).</Li>
          <Li>The list is device/browser-local and may be cleared — download to keep.</Li>
        </ul>
      </Section>

      <Section id="files-limits" title="File Types & Limits">
        <ul className="space-y-1.5">
          <Li><b>Images:</b> PNG, JPG, WebP.</Li>
          <Li><b>Videos:</b> MP4, MOV, WebM.</Li>
          <Li><b>Audio:</b> MP3, WAV, M4A, OGG, FLAC, AAC, WebM.</Li>
          <Li><b>Improve Quality image:</b> up to 25 MB.</Li>
          <Li><b>Avatar:</b> up to 5 MB input, stored 256×256 ≤ 300 KB.</Li>
          <Li><b>Brand fonts:</b> TTF/OTF up to 5 MB.</Li>
          <Li><b>Reels hook text:</b> up to 120 characters.</Li>
          <Li><b>Thumbnails:</b> 1280×720; Shorts 1080×1920.</Li>
        </ul>
      </Section>

      <Section id="troubleshooting" title="Tips & Fixes">
        <ul className="space-y-1.5">
          <Li><b>Slow at first:</b> the service may be waking up; wait and retry.</Li>
          <Li><b>Upload problems:</b> check file type is supported; try a smaller file.</Li>
          <Li><b>Voice copy off:</b> record 10–15s of clear speech (one person, quiet room).</Li>
          <Li><b>Captions don't match:</b> ensure selected audio matches spoken words.</Li>
          <Li><b>Missing files:</b> download to keep finished work.</Li>
          <Li><b>Swahili rushed:</b> lower Speaking pace and add a period at every sentence end.</Li>
          <Li><b>CORS errors:</b> ensure frontend URL is allowed by the backend.</Li>
          <Li><b>Uploads fail / no output URL:</b> check R2 credentials or use local fallback; verify FFmpeg.</Li>
          <Li><b>Brand font unavailable:</b> uploads are stored with R2, but a font uploaded before that change can expire after a restart — upload it again in Text style. Exports fall back to the default font instead of failing.</Li>
          <Li><b>Pro upscaling unavailable:</b> server needs optional AI weights; Fast still works.</Li>
        </ul>
      </Section>

      <Section id="faq" title="FAQ">
        <ul className="space-y-1.5">
          <Li><b>Does it transcribe audio?</b> No — captions come from your script.</Li>
          <Li><b>Can I clone any voice?</b> Only with a clear 10–15s sample and a supported engine.</Li>
          <Li><b>Where are files saved?</b> My Files on this device; download to keep permanently.</Li>
          <Li><b>Is internet required?</b> Online engines (Azure/ElevenLabs/Cartesia) need it; local engines work offline.</Li>
          <Li><b>Can I edit after export?</b> Re-run with adjusted settings; originals stay in My Files.</Li>
          <Li><b>What's the best order?</b> Create Speech → Mix → Improve Quality → Edit Video → Captions → Ready to Post.</Li>
        </ul>
      </Section>

      <Section id="updates" title="What's New">
        <ul className="space-y-1.5">
          <Li><b>Drag &amp; drop everywhere:</b> drop files onto any dashed zone (or click/press Enter to browse) across uploads, voice samples, overlays, avatars, and Music Studio imports.</Li>
          <Li><b>Queue reorder + keyboard:</b> drag queue rows/cards to reorder (Cut, Captions, Edit Video, Join audios, Photos) or use Arrow Up/Down on the reorder handle.</Li>
          <Li><b>Brand fonts that stick:</b> uploaded fonts are kept in R2 and restored after a server restart; if an old saved font cannot be restored, exports use the default font and the picker asks you to upload it again.</Li>
          <Li><b>Pace control:</b> slider in Create Speech changes delivery speed without rewriting text.</Li>
          <Li><b>Smarter pauses:</b> breathes after sentences, pauses at commas, waits at paragraph breaks.</Li>
          <Li><b>Swahili clean-up:</b> numbers/dates/times become spoken Swahili; missing full stops added.</Li>
          <Li><b>File naming:</b> project name + date folder for logical sorting.</Li>
          <Li><b>My Files:</b> edited videos, captions, thumbnails, packages in one place.</Li>
          <Li><b>Improve Quality:</b> denoise, sharpen, upscale, colour-correct one image/video; optional AI upscaling.</Li>
          <Li><b>Facebook Reels + hook text:</b> 9:16 Reels setup, short opening hook, full-res vertical MP4s.</Li>
          <Li><b>Photos → Video:</b> arrange pictures, export MP4 with motion, transitions, optional audio.</Li>
          <Li><b>Download logic:</b> cross-origin files download reliably.</Li>
          <Li><b>Reels hook in Edit Video:</b> add an opening hook line to a single clip.</Li>
          <Li><b>Cut Segment:</b> remove a time interval from video or audio and keep the rest.</Li>
        </ul>
      </Section>
    </ManualShell>
  );
}