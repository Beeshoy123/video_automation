# Clip Room

The Clip room has two modes:

- **My channel** turns your own long videos into vertical Shorts. Upload a video or paste a YouTube link, find a moment, adjust it, add captions, and make a clip.
- **Campaign** follows a campaign brief. It adds approved-folder footage, a rights check, an official logo, caption rules, a compliance review, and a checked export package.

Both modes render on this computer. Campaign clips require a caption check and all compliance checks to pass before export.

## My channel

```mermaid
flowchart LR
  A[Upload or YouTube link] --> B[Find moments] --> C[Trim] --> D[Frame] --> E[Captions] --> G[Review cuts] --> F[Make clip]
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
| Cuts | Optional: remove pauses and filler words, one tick box per cut |
| Captions | Generate local English or Arabic speech captions, paste and spread words, or add lines one by one |

Auto captions use [Whisper.cpp](https://github.com/ggml-org/whisper.cpp) and run locally; no paid API or account is used. Install its `whisper-cli` executable and download the multilingual `ggml-small.bin` model (not an English-only model). The small model uses about 850 MB of memory. Set `WHISPER_MODEL_PATH` to the model file. If `whisper-cli` is not on your PATH, also set `WHISPER_CPP_PATH` to its executable. Restart the app after setting these paths. The executable and model are separate from `npm install`; after downloading them, transcription works offline.

Pull requests run the same transcription code against recordings of real people speaking English and Arabic; the plain-text transcripts appear in the GitHub Actions run summary.

On Windows, for example, set the paths in PowerShell before starting the app:

```powershell
$env:WHISPER_CPP_PATH = "C:\whisper.cpp\build\bin\whisper-cli.exe"
$env:WHISPER_MODEL_PATH = "C:\whisper.cpp\models\ggml-small.bin"
npm start
```

On macOS or Linux, use the matching paths to your build and model:

```sh
export WHISPER_CPP_PATH="$HOME/whisper.cpp/build/bin/whisper-cli"
export WHISPER_MODEL_PATH="$HOME/whisper.cpp/models/ggml-small.bin"
npm start
```

To try it, open **Clip → My channel**, choose a video and a 5–60 second clip, select automatic, English or Arabic, then click **Auto captions**. Automatic mode is passed explicitly to Whisper.cpp so it can detect English or Arabic instead of falling back to English. Captions are split into lines of up to six words; review and edit every generated line and its timing before clicking **Make clip**. In the Pop style, the highlight follows when each word was said (Arabic shows the whole line). If you change the number of words in a line, or move it far from the speech, its words are spread evenly instead. If the clip already has caption lines, the app asks before replacing them. Pasting words, spreading them across the clip and adding lines by hand still work.

**Find pauses and filler words** (under Make clip) lists quiet gaps of 0.6 seconds or more, and sounds such as um and uh. Untick any you want to keep; **Listen** plays that spot. The preview skips the ticked cuts and the exported clip leaves them out. Pauses come from the sound, so music or noise under the speech hides them. Filler words need Auto captions, and Whisper often leaves them out of its text, so some will be missed.

Moments are suggested by loudness, replayed YouTube heatmaps, stable score changes, or saved scene timing, not by what is said. Your moments, captions and style are remembered in this browser only. Only clip video you have the right to use.

## Campaign

1. **Choose a campaign brief.** The brief supplies its approved source folder and required caption rules.
2. **Add video and logo.** Confirm that you have the rights to each video. Add the campaign's official logo.
3. **Write the post caption.** Check the text, disclosure and hashtags against the campaign rules. Post text is kept separate from optional words shown on the video.
4. **Choose a highlight.** The app finds camera-cut moments. Campaign clips are 10–30 seconds long.
5. **Review and export.** The compliance report must pass before the three-platform export package is available.

### Campaign posting checklist and tracker

In **Campaign** mode, add a tracker entry for each clip before posting. Check that it uses campaign-approved footage and that `#ad` appears in both the video banner and the post caption. After posting, save the post link, minutes spent, views and approval state. Click **Posted now — start timer** to start its 30-minute submission countdown; the timer cannot be restarted for that clip.

Rate, fee, minimum pay and maximum pay per clip are editable per campaign. Defaults are $1 per 1,000 views, a 10% fee, a $3 minimum and a $500 maximum. Estimated pay is zero until the view-based amount reaches the minimum; otherwise the fee is deducted and the maximum is applied. Tracker data is stored locally in `data/campaigns/<campaign-id>/clip-tracker.json`.

Campaign source videos, logos, rights confirmations, and export files stay in the local `data/` folder. Do not share or publish an export until you have reviewed its caption, rights, and compliance details.

## Where the code is

| File | Job |
|---|---|
| `utils/quick-clip-service.js` | My channel uploads, speech transcription, moment analysis, and rendering |
| `utils/clip-engine/` | Shared moment, transcription, framing, caption, and render parts |
| `utils/shorts-repurposing-service.js` | Library Shorts drafts, shared-engine rendering, and approval/scheduling locks |
| `utils/campaign-intake-service.js` | Campaign briefs, footage rights, captions, compliance, and export |
| `utils/campaign-media-provider.js` | Campaign media analysis and FFmpeg integration |
| `routes/clip-routes.js`, `routes/operator-routes.js` | My channel and campaign API routes |
| `dashboard/index.html`, `dashboard/app.js`, `dashboard/clip-room.js` | Clip modes and controls |
| `test/quick-clip.test.js`, `test/shorts-repurposing.test.js`, `test/clipping.test.js` | Clip and campaign behavior tests |

My channel uploads and clips are stored in `data/clips/`. Library Shorts are stored in `data/shorts/`, and campaign files are stored in `data/campaigns/`. These are local user data, not source files to commit.
