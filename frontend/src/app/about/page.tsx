"use client";

export default function AboutPage() {
  return <AboutInner />;
}

function AboutInner() {
  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-8">
      <div>
        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">About Yakodonyo Studio</h1>
        <p className="mt-2 text-sm text-gray-600 sm:text-base">
          A browser-based studio for creating speech and short-form video in{" "}
          <b>English</b> and <b>Swahili</b> — from text to finished, publish-ready
          content.
        </p>
      </div>

      <section className="space-y-3 rounded-xl border bg-white p-4 shadow-sm sm:p-5">
        <h2 className="text-base font-semibold text-gray-900">What it does</h2>
        <ul className="space-y-1.5 text-sm text-gray-700">
          <li><b>Speech</b> — Turn written text into natural-sounding audio with voice cloning (EN/SW).</li>
          <li><b>Mix Audio</b> — Layer voice, ambient sounds, and music with auto-ducking and mastering.</li>
          <li><b>Improve Quality</b> — Denoise, sharpen, upscale, and colour-correct photos and videos.</li>
          <li><b>Edit Video</b> — Trim, zoom, stitch clips, attach audio, and add Reels hooks.</li>
          <li><b>Cut Segment</b> — Remove a time interval from video or audio and keep the rest.</li>
          <li><b>Photos → Video</b> — Arrange pictures into an animated MP4 with motion and transitions.</li>
          <li><b>Captions</b> — Burn word-by-word karaoke captions and opening hooks into video.</li>
          <li><b>Publish</b> — Generate thumbnails and 9:16 Reels/Shorts ready to post.</li>
          <li><b>Music Studio</b> — Make beats, manage samples, and track provenance.</li>
          <li><b>Files</b> — Browse, preview, download, and manage all saved results.</li>
        </ul>
      </section>

      <section className="space-y-3 rounded-xl border bg-white p-4 shadow-sm sm:p-5">
        <h2 className="text-base font-semibold text-gray-900">Tech stack</h2>
        <div className="grid gap-2 sm:grid-cols-2 text-sm text-gray-700">
          <div>
            <p className="font-medium text-gray-900">Frontend</p>
            <p className="text-xs text-gray-500">Next.js 14 · TypeScript · React 18 · Tailwind CSS</p>
          </div>
          <div>
            <p className="font-medium text-gray-900">Backend</p>
            <p className="text-xs text-gray-500">FastAPI · Python 3.11 · SQLite accounts</p>
          </div>
          <div>
            <p className="font-medium text-gray-900">Storage</p>
            <p className="text-xs text-gray-500">Cloudflare R2 via presigned URLs, local fallback</p>
          </div>
          <div>
            <p className="font-medium text-gray-900">Media</p>
            <p className="text-xs text-gray-500">FFmpeg · libx264 · libmp3lame · libass</p>
          </div>
          <div>
            <p className="font-medium text-gray-900">TTS Engines</p>
            <p className="text-xs text-gray-500">Azure, ElevenLabs, Kyutai, AfriSpeech, Msingi, MMS</p>
          </div>
          <div>
            <p className="font-medium text-gray-900">Hosting</p>
            <p className="text-xs text-gray-500">Vercel (frontend) + Railway (backend)</p>
          </div>
        </div>
      </section>

      <section className="space-y-3 rounded-xl border bg-white p-4 shadow-sm sm:p-5">
        <h2 className="text-base font-semibold text-gray-900">How it works</h2>
        <ol className="list-decimal space-y-1.5 pl-5 text-sm text-gray-700">
          <li>Create speech from text in English or Swahili.</li>
          <li>Mix your voice with background music or ambient sounds.</li>
          <li>Improve quality of photos and videos (denoise, sharpen, upscale).</li>
          <li>Edit video clips — trim, zoom, stitch, attach audio.</li>
          <li>Cut out unwanted time intervals from video or audio.</li>
          <li>Add karaoke captions and a short opening hook.</li>
          <li>Generate thumbnails and Reels/Shorts for posting.</li>
        </ol>
        <p className="text-sm text-gray-600">
          Tip: across the studio you can drag &amp; drop files onto dashed zones (or
          click/press Enter to browse), and reorder queues with drag handles or
          Arrow Up/Down.
        </p>
      </section>

      <section className="space-y-3 rounded-xl border bg-white p-4 shadow-sm sm:p-5">
        <h2 className="text-base font-semibold text-gray-900">Accounts &amp; data</h2>
        <ul className="space-y-1.5 text-sm text-gray-700">
          <li>Sign up with email and password; all creation tools require login.</li>
          <li>Saved files are stored per browser/device — download to keep them permanently.</li>
          <li>Profile page lets you add name, phone, avatar, and change password.</li>
          <li>Password reset available via email token flow.</li>
        </ul>
      </section>

      <section className="space-y-3 rounded-xl border bg-white p-4 shadow-sm sm:p-5">
        <h2 className="text-base font-semibold text-gray-900">Links</h2>
        <div className="flex flex-wrap gap-3">
          <a
            href="https://github.com/casuya-code/fuzzy-carnival"
            target="_blank"
            rel="noreferrer"
            className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            GitHub Repository
          </a>
          <a
            href="/instruction-manual"
            className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            Help &amp; Manual
          </a>
          <a
            href="/quality-guide"
            className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            Quality Guide
          </a>
        </div>
      </section>

      <p className="text-center text-xs text-gray-400">
        Yakodonyo Studio · MIT License
      </p>
    </div>
  );
}
