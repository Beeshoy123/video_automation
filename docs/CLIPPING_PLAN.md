# Clipping side hustle: start plan

Campaign facts checked 30 December 2026. Code and other tools reviewed 31 December 2026. Campaign rates and budgets change daily, so check the campaign page before you edit.

## Start here: one campaign

[Boxabl Official Clipping](https://contentrewards.com/c/campaigns/188c3e39-7850-4896-94df-e7a5be0cfec3) (run by Clip Farm)

| Item | Value when checked |
|---|---|
| Status | Accepting clips |
| Application | Not needed |
| Rate | $1.00 per 1,000 views, before the 10% fee |
| Minimum per clip | $3.00 (about 3,000 views) |
| Maximum per clip | $500 |
| Budget left | $75,847 of $110,065 |
| Platforms | YouTube, TikTok, Instagram, X |
| Footage | Approved Boxabl videos (house tours, factory, demos) |
| Banned | Kanye West footage |

Rate check: a listing updated 10 December also showed $1.00, but an older stored copy (26 October) showed $0.50. Confirm the live rate, minimum and budget when you join.

The full rules and files show only after you join. Look for an audience-country rule.

## Steps

1. Create a [Content Rewards](https://contentrewards.com) account (18+).
2. Check that Whop can pay out to your country.
3. Connect TikTok and Instagram. Instagram must be a Business account.
4. Join the campaign and read the brief twice.
5. Clip in the Clip Room, **My channel** mode. Install yt-dlp (YouTube links) and Whisper (auto captions) first; see [CLIP_ROOM.md](CLIP_ROOM.md).
6. Put `#ad` in the top banner and at the top of the post caption.
7. Post, press **Posted now** in the Campaign mode tracker, then submit the link **within 30 minutes**.
8. Record views and approval in the tracker. Wait for approval. Earnings run in rounds of 7 days plus a 3-day hold.

```
Join -> get footage -> clip -> #ad -> post -> submit (30 min) -> approval -> payout
```

Before the first post, create a **Boxabl** campaign in Campaign mode. Clips made in My channel do not appear in its tracker, so add one entry per post by hand.

## First-week goal

Post 5 clips. For each one, write down minutes spent, views and approval.

Example only: 10 clips x 5,000 views x $1.00 / 1,000 = $50, or $45 after the fee. A clip under about 3,000 views earns nothing on this campaign.

## Built in the code: done

Checked against the code on 31 December 2026. 34/34 system tests, 56/56 unit tests and lint passed. Not tried on the Windows computer, with Whisper, or with a real YouTube download.

| # | Feature | Status | Note |
|---|---|---|---|
| 1 | Auto captions from speech | ✅ Done | Needs Whisper installed |
| 2 | Edit caption lines | ✅ Done | |
| 5 | Fix the 17-second lead-in bug | ✅ Done | |
| 6 | `#ad` on screen | ✅ Done | Type it in the top banner |
| 7 | Campaign checklist | ✅ Done | Campaign mode |
| 8 | 30-minute timer, views, money | ✅ Done | Campaign mode |
| 9 | YouTube "most replayed" moments | ✅ Done | Needs yt-dlp |
| 11 | Cut pauses and filler words, with review | ✅ Done | |

## Not built yet

| # | Feature | Status |
|---|---|---|
| 4 | Pick moments from what is said | **Next** |
| 3 | Arabic word highlight | Later |
| 10 | Auto-crop that follows the speaker | Later |
| 12 | Football goals from score and crowd noise (ours reads score changes only) | Try Clips Kitty first |

### Next: find moments from speech

```
Whole video -> Whisper -> ~90 s overlapping pieces -> AI ranks -> snap to words -> review screen
```

- The piece-by-piece method can follow OpenShorts (`clip_selection.py`, MIT; keep its license notice if code is copied).
- Needs an AI key, such as Gemini or OpenAI. The transcript is sent to that service.
- Transcribing a whole video is new: today only the chosen clip is transcribed. It may be slow without a graphics card.

## Known limits

- One tracker entry holds one post link and one view count, so TikTok and Instagram need separate entries.
- There is no "submitted" tick, so the app cannot tell whether the deadline was met.
- The timer starts when **Posted now** is pressed and cannot be reset.
- Checklist ticks do not check the actual video or caption.
- Score-change suggestions skip a change in roughly the last 8 seconds of a video.
- [STUDIO_PLAN.html](STUDIO_PLAN.html) is out of date (it says there is no speech-to-text).

## Other repos compared

| | Ours | [OpenShorts](https://github.com/mutonby/openshorts) | [Clips Kitty](https://github.com/ColinGPT9/clips-studio) | [SupoClip](https://github.com/FujiwaraChoki/supoclip) |
|---|---|---|---|---|
| Auto captions | Yes (local Whisper.cpp) | Yes | Yes | Yes |
| Arabic | Yes (local Whisper.cpp) | Not checked | Arabic style | Right-to-left support |
| Picks moments from speech | No | Yes | Yes | Yes |
| Crop follows the subject | No (manual) | Yes | Yes | Yes |
| Football goals | Score changes | Not checked | Yes | Not checked |
| Setup | Light | Docker | Windows 10/11, 16 GB RAM, graphics card optional | Docker |
| License | MIT | MIT (`cloud/` folder excluded) | Apache-2.0 (some bundled parts differ) | Noncommercial, with a solo-creator exception |

SupoClip allows one person who self-hosts it to earn from their own channels or clipping campaigns. No client or team work. Do not copy its code into this MIT project.

Also worth a look: [FunClip](https://github.com/modelscope/FunClip) (MIT), [youtube-heatmap-clipper](https://github.com/naufaljct48/youtube-heatmap-clipper) (MIT), [opensource-clipping](https://github.com/NaufalRizqullah/opensource-clipping) (MIT), [autoclip](https://github.com/artbyjazi/autoclip) (MIT).

These notes come from reading their code and docs. None of them has been run or tested.

## Rules to remember

- Use only footage the campaign allows.
- No bought or bot views.
- One post can go into one campaign, once.
- Campaign pay is not YouTube ad money. YouTube's reused-content rules apply even with permission.
- TikTok Creator Rewards is not open in any Arab country.

## Sources

- https://contentrewards.com/articles/get-paid-to-clip-videos
- https://contentrewards.com/articles/best-clipping-campaigns-for-beginners
- https://contentrewards.com/articles/why-clips-get-rejected
- https://monetizedchecker.com/blog/youtube-inauthentic-content-policy-2026
- https://mwyc.net/en/blog/tiktok-monetization-requirements-arab-countries
