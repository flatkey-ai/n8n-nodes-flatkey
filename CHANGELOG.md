# Changelog

## Not released yet

- Kling 4.0 Flash offers 720p only, as Flatkey does since December 31, 2026. For 1080p, choose Kling 4.0.

## 0.1.3 (2026-12-29)

- The package page says what Flatkey is: an AI infrastructure platform with image, video and text models. The nodes work as before.

## 0.1.2 (2026-12-27)

- A run with more than ten files or videos no longer stops with "Too many requests at once". Flatkey takes ten uploads and ten video downloads a minute from one internet address, and the node now waits until the next one is let through.
- **Return a Link** works with every image model, and the link is good for 12 hours. When no link can be made, the image comes as a file together with the reason.
- New video models: Kling 4.5 Preview and Magi 2.
- The test of the credential says when Flatkey does not accept the key.

## 0.1.1 (2026-12-27)

- When the connection breaks after an image or a video was ordered, the node now says that the order may have been accepted, and where to look for the result. Before, people read n8n's own advice to send the request again, which could order and charge a second one.
- An order that never reached Flatkey, because there was no connection at all, is sent again by itself.
- A connection that stays away for a while no longer ends the wait for a video.
- Tested with n8n 3.

## 0.1.0 (2026-12-27)

First version.

- **Flatkey** generates images with Seedream and Gemini, and videos with Seedance, MiniMax H3, Wan, HappyWan and Kling. It also gets a video that was ordered earlier and reads your balance. An AI Agent can use it as a tool.
- **Flatkey Chat Model** runs the chat models of Flatkey in an AI Agent or a chain.
- **Flatkey API** is the credential for both. n8n tests it by reading your balance.
