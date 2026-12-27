# Clip to Shorts: Quick clip

Turn a long video into vertical 1080×1920 MP4 Shorts on your own computer. No API key is needed.

## The flow

```mermaid
flowchart LR
  A[Upload video] --> B[Find loud moments] --> C[Trim] --> D[Frame] --> E[Captions] --> F[Render MP4]
```

## Use it

1. Run `npm install`, then `npm start`.
2. Open `http://localhost:3456` and click **Clip** in the sidebar.
3. Add a video, pick a moment, adjust, then click **Render MP4**.

## Controls

| Step | What you can set |
|---|---|
| Upload | MP4, MOV, M4V or WebM, up to 4 GB (`MAX_CLIP_UPLOAD_GB`) |
| Find loud moments | 15, 30, 45 or 60 second clips; 3, 5 or 8 suggestions |
| Trim | Start time and length (5 to 60 seconds) |
| Frame | Fill, Blur background or Fit; left/right focus; zoom |
| Extras | Top banner, channel tag, progress bar |
| Captions | Paste the words and spread them across the clip, or add lines one by one |

## Limits

- Moments are ranked by **loudness only**, not by what is said.
- Captions are typed or pasted. There is no speech-to-text.
- No music and no face tracking.
- Finished clips are downloaded from the Clip room. They do not appear in Library yet.
- There are no rights checks here. Only clip video you have the right to use.
- **Campaign clips** are a separate tool with rights checks. It needs a full FFmpeg install.

## Where the code is

| File | Job |
|---|---|
| `utils/quick-clip-service.js` | Uploads, loudness analysis, rendering |
| `utils/clip-captions.js` | Captions, banner and channel tag |
| `routes/clip-routes.js` | `/api/clips/*` endpoints and the render queue |
| `dashboard/clip-room.js`, `clip-room.css` | The Clip room screen |
| `dashboard/clip-geometry.js` | Framing math shared by preview and export |
| `test/quick-clip.test.js` | Tests |

Uploads and rendered clips are stored in `data/clips/`, which Git ignores.
