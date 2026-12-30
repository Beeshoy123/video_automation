# Clipping side hustle: start plan

Checked 30 December 2026. Campaign rates and budgets change daily, so check the campaign page before you edit.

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

The full rules and files show only after you join. Look for an audience-country rule.

## Steps

1. Create a [Content Rewards](https://contentrewards.com) account (18+).
2. Check that Whop can pay out to your country.
3. Connect TikTok and Instagram. Instagram must be a Business account.
4. Join the campaign and read the brief twice.
5. Clip in the Clip Room, **My channel** mode. Use 30-second clips or longer (see the bug below).
6. Put `#ad` in the top banner and at the top of the post caption.
7. Post, then submit the link **within 30 minutes**.
8. Wait for approval. Earnings run in rounds of 7 days plus a 3-day hold.

```
Join -> get footage -> clip -> #ad -> post -> submit (30 min) -> approval -> payout
```

## First-week goal

Post 5 clips. For each one, write down minutes spent, views and approval.

Example only: 10 clips x 5,000 views x $1.00 / 1,000 = $50, or $45 after the fee. A clip under about 3,000 views earns nothing on this campaign.

## Ideas list

| # | Idea | Already exists in | Status |
|---|---|---|---|
| 1 | Auto captions from speech | Clips Kitty, SupoClip | Try their tools first |
| 2 | Edit those caption lines | Clips Kitty, SupoClip | Try their tools first |
| 3 | Arabic word highlight | SupoClip (likely) | Later |
| 4 | Pick moments from what is said | Clips Kitty, SupoClip | Try their tools first |
| 5 | Fix the 17-second lead-in bug | Ours | To fix |
| 6 | `#ad` on screen | Ours (top banner) | Works today |
| 7 | Campaign checklist | Ours and Clips Kitty, partly | Later |
| 8 | 30-minute timer, views, money | Clips Kitty tracks submissions | Later |
| 9 | YouTube "most replayed" moments | youtube-heatmap-clipper | Worth adding |
| 10 | Auto-crop that follows the speaker | Clips Kitty, SupoClip | Try their tools first |

### The bug (idea 5)

Moment finding starts every clip 17 seconds before the loudest point. A 15-second clip ends before that point.

```
Video time   83s           98s  100s
15s clip     [=============]     loud  (missed)
30s clip     [==================loud====]
```

Code: `utils/clip-engine/finding.js`, `findLoudMoments`. Two tests check the "17 seconds" wording.

## Other repos compared

| | Ours | [Clips Kitty](https://github.com/ColinGPT9/clips-studio) | [SupoClip](https://github.com/FujiwaraChoki/supoclip) |
|---|---|---|---|
| GitHub stars | n/a | 953 | 4,668 |
| Auto captions | No | Yes | Yes |
| Arabic | Typed only | Arabic style | Right-to-left support |
| Setup | Light | Windows 10/11, 16 GB RAM | Docker |
| License | MIT | Apache-2.0 | Noncommercial, with a solo-creator exception |

SupoClip allows one person who self-hosts it to earn from their own channels or clipping campaigns. No client or team work. Read its license before using it.

Also worth a look: [youtube-heatmap-clipper](https://github.com/naufaljct48/youtube-heatmap-clipper) (MIT), [opensource-clipping](https://github.com/NaufalRizqullah/opensource-clipping) (MIT), [autoclip](https://github.com/artbyjazi/autoclip) (MIT).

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
