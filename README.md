# GPU-Heater Coder

GPU-Heater Code Assistant & Architect for Visual Studio Code.

## Features

- **FIM Auto-Complete**: Inline Fill-In-the-Middle suggestions powered by the active GPU-Heater model.
- **AI Editor Actions**: Select code, right-click, and use GPU-Heater to fix errors, refactor, explain, or generate tests.
- **Train with Selection**: Send selected code (or the active file when nothing is selected) to the GPU-Heater knowledge base.
- **Workspace Tools**: Inspect the open folder, generate a project scaffold, and review or commit Git changes.
- **Chat Panel**: Chat with the active GPU-Heater model and optionally include the current file or workspace context.
- **Profile-aware AI Options**: Web Search, Archive Search, Knowledge Base, Context, Learn, Unlimited Token, and Bypass Enhancing are synchronized with the active GPU-Heater profile.
- **40 UI languages**: The panel provides the same language set as the supplied GPU-Heater backend.

## Requirements

- Visual Studio Code **1.134.0 or newer**.
- GPU-Heater running locally. The default backend address is `http://127.0.0.1:2004`.
- Node.js and npm are required only when building the extension from source.

The extension targets the current GPU-Heater coder API, including `/api/coder/ide/fim-complete`, `/api/coder/ide/inline-action`, `/api/coder/scaffold_stream`, `/api/chat-options`, and `/api/generate_stream`.

## Installation

1. Download the `.vsix` package from Releases.
2. In VS Code, open **Extensions**.
3. Choose **Install from VSIX...** from the Extensions menu.
4. Select the downloaded `gpu-heater-vscode-1.1.0.vsix` file.

## Build from source

Open a terminal in the extension project directory (`gpu-heater-vscode`) and run:

```bash
npm install
npm run compile
```

This compiles the extension into `dist/extension.js`.

To create a distributable VSIX package (the VS Code packaging command runs the production prepublish build):

```bash
npx @vscode/vsce package
```

The generated `.vsix` file will be placed in the project directory.

Useful development commands:

```bash
npm run watch
npm run lint
npm test
```

## Configuration

Open **Settings** in VS Code and search for **GPU-Heater**:

- **GPU-Heater: Api Base Url**: Backend URL. Defaults to `http://127.0.0.1:2004`.
- **GPU-Heater: Auto Complete Enabled**: Enable or disable inline FIM completion.
- **GPU-Heater: Language**: Language used by the extension panel.

The extension sends backend API requests from the VS Code extension host rather than directly from the webview, so the panel does not depend on browser CORS configuration.

## Usage

- **Chat**: Open the GPU-Heater activity-bar view. Choose a context scope (`Auto`, `File`, `Workspace`, or `None`) and send a prompt.
- **Auto-Complete**: Enable Auto Complete in the panel or Settings. Accept an inline suggestion with the configured VS Code suggestion key (usually `Tab`).
- **Editor Actions**: Select code, right-click, and choose a GPU-Heater action.
- **Inspect Folder**: Right-click a folder in Explorer and select **GPU-Heater: Inspect Folder**.
- **Project Generation**: Open an empty project folder, select the Project tab, provide a framework and a prompt, and choose Generate.
- **Git**: Open the Git tab to refresh the active workspace status or create a commit.

## Notes

- Chat options are loaded from and saved to the active GPU-Heater profile via `/api/chat-options`.
- Workspace context is collected through the VS Code workspace API and included in the prompt; it is bounded to keep requests manageable.
- The extension does not add a separate Coder Mode or Think option because the current GPU-Heater chat API does not expose those controls.
