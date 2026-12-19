# Roundhouse brand

![Roundhouse brand board](brand-board.png)

**The idea:** A turntable in a roundhouse: every train comes in on one track and leaves on the line it needs.

## Files

All in [`assets/brand`](../assets/brand).

| File | Use it for |
| --- | --- |
| `roundhouse-logo.svg` | The main logo on dark backgrounds. |
| `roundhouse-logo-on-light.svg` | The logo on light backgrounds. |
| `roundhouse-logo-transparent.png` | The main logo where SVG isn't accepted. |
| `roundhouse-logo-on-bg.svg` / `.png` | The logo on its own background colour, for social posts and previews. |
| `roundhouse-wordmark.svg`, `roundhouse-wordmark-on-light.svg` | The name alone, where the symbol already appears nearby. |
| `roundhouse-symbol.svg`, `roundhouse-symbol-on-light.svg` | The symbol alone: avatars, favicons, small spaces. |
| `roundhouse-app-icon.svg`, `roundhouse-app-icon-1024.png` | App and home screen icons. |

## Colour

| Name | Hex | Use |
| --- | --- | --- |
| Night | `#0B0F19` | The main background. |
| Card | `#111726` | Cards and panels. |
| Ink | `#E8ECF5` | Text on Night. |
| Body | `#A4ADC4` | Longer text. |
| Signal | `#7CF0FF` | The accent: buttons, links, live routes. |
| Green | `#5BE3A2` | Answered. |
| Rose | `#FF6B8B` | Errors and fallbacks. |

Ink on Night has a contrast of 16 to 1, Body on Night 8.6 to 1 and Signal on Night 14 to 1. Signal buttons use Night text.

## Type

- **Logo:** the wordmark is drawn as outlines in the SVG files. Use the files instead of retyping it.
- **Headings:** Unbounded.
- **Everything else you read:** Geist.
- **Code, logs and amounts:** JetBrains Mono.

All are free under the SIL Open Font Licence and ship in [`site/fonts`](../site/fonts).

## Logo rules

- Leave clear space around the logo at least half the symbol's height on every side.
- Smallest size: 96 pixels wide for the full logo, 20 pixels for the symbol.
- Use the main files on dark backgrounds and the `-on-light` files on light ones. Don't put the logo on busy photos.
- Don't stretch, rotate, recolour, add shadows or outlines, or rearrange the symbol and the name.

## Voice

Short and technical, like a good engineer answering in chat. Say what happens and what it costs: "Provider A returned 503, so it fell back to Provider C. 1.1 s, $0.004."

## Using the name and logo

The code is released under the MIT licence, but the Roundhouse name and logo identify this project. You're welcome to use them to point to Roundhouse, for example in an article, a tutorial or a link to this repository. Please don't use them as the name or logo of your own product, a fork you publish, or a hosted service, and don't suggest that Roundhouse or Aman Dudeja endorses something it doesn't. If you publish your own version, give it its own name.
