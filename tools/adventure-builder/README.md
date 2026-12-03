# Adventure Builder (desktop helper)

A standalone page for writing an adventure on a desktop computer. It is in the repo but is not part of the app or the GitHub Pages build.

## Use it

1. Double-click `adventure-builder.html`. It opens in your browser (Chrome, Edge or Firefox). No install or internet is needed.
2. Fill in the title, opening scene, components and Story Cards.
3. Click **Save JSON**. The file goes to your Downloads folder.
4. In the app, import that file with the normal adventure import.

**Open JSON…** loads a file you saved earlier (or an adventure exported from the app) so you can keep editing. Anything the form does not show, such as messages, settings and card history, is kept as it was.

## Notes

- The form starts with the app's default **Global Generation Rules**. Edit or remove it as you like.
- AI Instructions, Plot Essentials and Narration Rules can each appear once.
- Relationship cards link two or more Character cards. They have no trigger keys. A blank title becomes the character names.
- Brains are not supported here yet.
- `tests/adventureBuilder.test.ts` checks that the builder's output still imports correctly. If the app's adventure format changes, update this page too.
