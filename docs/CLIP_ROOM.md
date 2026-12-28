# Clip Room

The Clip room has two modes:

- **My channel** turns your own long videos into vertical Shorts. Upload a video or paste a YouTube link, find a moment, adjust it, add captions, and make a clip.
- **Campaign** follows a campaign brief. It adds approved-folder footage, a rights check, an official logo, caption rules, a compliance review, and a checked export package.

Both modes render on this computer. Campaign clips require a caption check and all compliance checks to pass before export.

## My channel

```mermaid
flowchart LR
  A[Upload or YouTube link] --> B[Find moments] --> C[Trim] --> D[Frame] --> E[Captions] --> F[Make clip]
```

### Use it

1. Run `npm install`, then `npm start`.
2. Open `http://localhost:3456`, choose **Clip**, then **My channel**.
3. Add a video, pick a moment, adjust it, and click **Make clip**.

### YouTube links

Paste a link to one video under **Add video**. The app downloads it to your computer, then treats it like an upload.

- Install yt-dlp once. On Windows: `winget install yt-dlp.yt-dlp`, then restart the terminal and the app. Set `YTDLP_PATH` if it is somewhere unusual.
- Picks up to 1080p. Playlists and live streams are not downloaded. Private or sign-in-only videos fail.
- YouTube changes often. If links stop working, run `winget upgrade yt-dlp.yt-dlp`.
- YouTube's terms restrict downloading. Only use your own videos, or ones you have permission to clip.

### Controls

| Step | What you can set |
|---|---|
| Upload | MP4, MOV, M4V or WebM, up to 4 GB (`MAX_CLIP_UPLOAD_GB`) |
| Find moments | Loudness suggestions, or score changes inside a selected box |
| Trim | Start time and length (5 to 60 seconds) |
| Frame | Fill, Blur background or Fit; left/right focus; zoom |
| Extras | Top banner, channel tag, progress bar |
| Captions | Paste the words and spread them across the clip, or add lines one by one |

Moments are suggested by loudness, stable score changes, or saved scene timing, not by what is said. Captions are typed or pasted; there is no speech-to-text. Your moments, captions and style are remembered in this browser only. Only clip video you have the right to use.

## Campaign

1. **Choose a campaign brief.** The brief supplies its approved source folder and required caption rules.
2. **Add video and logo.** Confirm that you have the rights to each video. Add the campaign's official logo.
3. **Write the post caption.** Check the text, disclosure and hashtags against the campaign rules. Post text is kept separate from optional words shown on the video.
4. **Choose a highlight.** The app finds camera-cut moments. Campaign clips are 10–30 seconds long.
5. **Review and export.** The compliance report must pass before the three-platform export package is available.

Campaign source videos, logos, rights confirmations, and export files stay in the local `data/` folder. Do not share or publish an export until you have reviewed its caption, rights, and compliance details.

## Where the code is

| File | Job |
|---|---|
| `utils/quick-clip-service.js` | My channel uploads, loudness analysis, and render requests |
| `utils/clip-engine/` | Shared moment, framing, caption, and render parts |
| `utils/shorts-repurposing-service.js` | Library Shorts drafts, shared-engine rendering, and approval/scheduling locks |
| `utils/campaign-intake-service.js` | Campaign briefs, footage rights, captions, compliance, and export |
| `utils/campaign-media-provider.js` | Campaign media analysis and FFmpeg integration |
| `routes/clip-routes.js`, `routes/operator-routes.js` | My channel and campaign API routes |
| `dashboard/index.html`, `dashboard/app.js`, `dashboard/clip-room.js` | Clip modes and controls |
| `test/quick-clip.test.js`, `test/shorts-repurposing.test.js`, `test/clipping.test.js` | Clip and campaign behavior tests |

My channel uploads and clips are stored in `data/clips/`. Library Shorts are stored in `data/shorts/`, and campaign files are stored in `data/campaigns/`. These are local user data, not source files to commit.
