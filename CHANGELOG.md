# Changelog

## 0.1.1 (unreleased)

- When the connection breaks after an image or a video was ordered, the node now says that the order may have been accepted, and where to look for the result. Before, people read n8n's own advice to send the request again, which could order and charge a second one.
- An order that never reached Flatkey, because there was no connection at all, is sent again by itself.
- A connection that stays away for a while no longer ends the wait for a video.
- Tested with n8n 3.

## 0.1.0 (2026-12-27)

First version.

- **Flatkey** generates images with Seedream and Gemini, and videos with Seedance, MiniMax H3, Wan, HappyWan and Kling. It also gets a video that was ordered earlier and reads your balance. An AI Agent can use it as a tool.
- **Flatkey Chat Model** runs the chat models of Flatkey in an AI Agent or a chain.
- **Flatkey API** is the credential for both. n8n tests it by reading your balance.
