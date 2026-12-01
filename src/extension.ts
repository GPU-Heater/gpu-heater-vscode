import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

type ApiRequestMessage = {
    type: 'apiRequest';
    requestId: string;
    path: string;
    method?: string;
    body?: unknown;
};

type ApiStreamMessage = {
    type: 'apiStream';
    streamId: string;
    path: string;
    fields?: Record<string, unknown>;
    contentType?: 'json' | 'form';
};

const TEXT_FILE_EXTENSIONS = new Set([
    '.c', '.cc', '.cpp', '.cs', '.css', '.go', '.h', '.hpp', '.html', '.java',
    '.js', '.jsx', '.json', '.md', '.mjs', '.php', '.py', '.rb', '.rs', '.scss',
    '.sh', '.sql', '.svelte', '.toml', '.ts', '.tsx', '.txt', '.vue', '.xml',
    '.yaml', '.yml', '.ini'
]);

const WORKSPACE_EXCLUDES = '**/{node_modules,.git,dist,build,.venv,venv,__pycache__,.next,target,vendor,coverage}/**';

function getApiBaseUrl(): string {
    const configured = vscode.workspace.getConfiguration('gpu-heater').get<string>(
        'apiBaseUrl',
        'http://127.0.0.1:2004'
    );
    return configured.replace(/\/+$/, '');
}

function isAllowedApiPath(value: unknown): value is string {
    return typeof value === 'string' && value.startsWith('/api/') && !value.startsWith('//');
}

async function collectWorkspaceContext(includeContents: boolean): Promise<string> {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders?.length) {
        return '';
    }

    const fileUris = await vscode.workspace.findFiles(
        '**/*',
        WORKSPACE_EXCLUDES,
        includeContents ? 80 : 150
    );
    const relativePaths = fileUris.map(uri => vscode.workspace.asRelativePath(uri, false));
    const sections: string[] = [
        'Workspace file tree:',
        ...relativePaths
    ];

    if (!includeContents) {
        return sections.join('\n');
    }

    let remainingChars = 24000;
    for (const uri of fileUris) {
        if (remainingChars <= 0) break;

        const extension = path.extname(uri.fsPath).toLowerCase();
        if (!TEXT_FILE_EXTENSIONS.has(extension)) continue;

        try {
            const bytes = await vscode.workspace.fs.readFile(uri);
            if (bytes.byteLength > 96 * 1024) continue;

            const content = Buffer.from(bytes).toString('utf8');
            if (content.includes('\u0000')) continue;

            const snippet = content.slice(0, Math.min(3500, remainingChars));
            if (!snippet.trim()) continue;

            sections.push(`\n--- ${vscode.workspace.asRelativePath(uri, false)} ---\n${snippet}`);
            remainingChars -= snippet.length;
        } catch {

        }
    }

    return sections.join('\n');
}

export function activate(context: vscode.ExtensionContext) {
    const provider = new HeaterChatViewProvider(context.extensionUri);
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider('gpu-heater.chatView', provider)
    );

    const fimProvider = vscode.languages.registerInlineCompletionItemProvider({ pattern: '**' }, {
        async provideInlineCompletionItems(document, position) {
            const isEnabled = vscode.workspace.getConfiguration('gpu-heater').get<boolean>('autoCompleteEnabled', false);
            if (!isEnabled) return [];

            const offset = document.offsetAt(position);
            const text = document.getText();
            const prefix = text.substring(Math.max(0, offset - 1000), offset);
            const suffix = text.substring(offset, Math.min(text.length, offset + 1000));

            try {
                const response = await fetch(`${getApiBaseUrl()}/api/coder/ide/fim-complete`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ prefix, suffix })
                });
                if (!response.ok) return [];

                const data = await response.json() as { success?: boolean; completion?: string };
                if (data.success && data.completion) {
                    return [new vscode.InlineCompletionItem(data.completion)];
                }
            } catch {

            }
            return [];
        }
    });
    context.subscriptions.push(fimProvider);

    const execInlineAction = async (actionType: string) => {
        const editor = vscode.window.activeTextEditor;
        if (!editor) {
            vscode.window.showWarningMessage('Open a file before running a GPU-Heater code action.');
            return;
        }

        const selectedCode = editor.document.getText(editor.selection);
        const language = editor.document.languageId;
        const workspacePath = vscode.workspace.workspaceFolders?.[0].uri.fsPath || '';

        const payload: Record<string, unknown> = {
            workspace_path: workspacePath
        };
        let endpoint = '/api/coder/ide/inline-action';

        if (actionType === 'fixError') {
            const errorText = await vscode.window.showInputBox({
                prompt: 'Enter Error Log:',
                title: 'GPU-Heater Debug'
            });
            if (errorText === undefined) return;

            payload.error = errorText;
            payload.file_content = editor.document.getText();
            payload.current_file = editor.document.uri.fsPath;
            endpoint = '/api/coder/ide/fix-error';
        } else {
            if (!selectedCode.trim()) {
                vscode.window.showWarningMessage('Select code before running this action.');
                return;
            }
            payload.selected_code = selectedCode;
            payload.action_type = actionType;
            payload.language = language;
        }

        try {
            const response = await fetch(`${getApiBaseUrl()}${endpoint}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const data = await response.json() as {
                success?: boolean;
                fix?: string;
                result?: string;
                error?: string;
            };

            if (!response.ok || !data.success) {
                vscode.window.showErrorMessage(data.error || `GPU-Heater request failed (${response.status}).`);
                return;
            }

            const result = data.fix || data.result || '';
            if (actionType === 'explain') {
                provider.sendMessageToWebview({
                    type: 'addBotResponse',
                    title: 'Explanation for Selected Code',
                    content: result
                });
                await vscode.commands.executeCommand('gpu-heater.chatView.focus');
            } else if (result) {
                const document = await vscode.workspace.openTextDocument({
                    content: result,
                    language
                });
                await vscode.window.showTextDocument(document, { preview: false });
            } else {
                vscode.window.showInformationMessage('GPU-Heater completed the action.');
            }
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            vscode.window.showErrorMessage(`GPU-Heater API Error: ${message}`);
        }
    };

    const inspectFolder = async (uri?: vscode.Uri) => {
        const folderPath = uri?.fsPath || vscode.workspace.workspaceFolders?.[0].uri.fsPath || '';
        if (!folderPath) {
            vscode.window.showWarningMessage('No folder found to inspect.');
            return;
        }

        try {
            const response = await fetch(`${getApiBaseUrl()}/api/coder/inspect`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ path: folderPath })
            });
            const data = await response.json() as {
                success?: boolean;
                data?: string;
                error?: string;
            };

            if (response.ok && data.success) {
                const resultText = `# Folder Analysis (${folderPath})\n\n${data.data || ''}`;
                const doc = await vscode.workspace.openTextDocument({ content: resultText, language: 'markdown' });
                await vscode.window.showTextDocument(doc, { preview: false });
            } else {
                vscode.window.showErrorMessage(`Inspection failed: ${data.error || response.statusText}`);
            }
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            vscode.window.showErrorMessage(`GPU-Heater API Error: ${message}`);
        }
    };

    const trainSnippet = async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor) return;

        let content = editor.document.getText(editor.selection);
        if (!content.trim()) {
            content = editor.document.getText();
        }
        if (!content.trim()) {
            vscode.window.showWarningMessage('No code or text to train.');
            return;
        }

        const filename = path.basename(editor.document.uri.fsPath) || 'Snippet';
        try {
            const response = await fetch(`${getApiBaseUrl()}/api/coder/ide/train-snippet`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ content, filename })
            });
            const data = await response.json() as {
                success?: boolean;
                message?: string;
                error?: string;
            };

            if (response.ok && data.success) {
                vscode.window.showInformationMessage(data.message || 'Snippet trained successfully.');
            } else {
                vscode.window.showErrorMessage(`Training failed: ${data.error || response.statusText}`);
            }
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            vscode.window.showErrorMessage(`GPU-Heater API Error: ${message}`);
        }
    };

    context.subscriptions.push(vscode.commands.registerCommand('gpu-heater.fixError', () => execInlineAction('fixError')));
    context.subscriptions.push(vscode.commands.registerCommand('gpu-heater.refactor', () => execInlineAction('refactor')));
    context.subscriptions.push(vscode.commands.registerCommand('gpu-heater.explain', () => execInlineAction('explain')));
    context.subscriptions.push(vscode.commands.registerCommand('gpu-heater.tests', () => execInlineAction('tests')));
    context.subscriptions.push(vscode.commands.registerCommand('gpu-heater.inspectFolder', inspectFolder));
    context.subscriptions.push(vscode.commands.registerCommand('gpu-heater.trainSnippet', trainSnippet));
}

class HeaterChatViewProvider implements vscode.WebviewViewProvider {
    private _view?: vscode.WebviewView;
    private readonly activeStreams = new Map<string, AbortController>();

    constructor(private readonly _extensionUri: vscode.Uri) {}

    public resolveWebviewView(webviewView: vscode.WebviewView) {
        this._view = webviewView;

        const webviewFolderUri = vscode.Uri.joinPath(this._extensionUri, 'webview');
        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [webviewFolderUri]
        };

        const uiPath = vscode.Uri.joinPath(webviewFolderUri, 'ui.html');
        const langPath = vscode.Uri.joinPath(webviewFolderUri, 'lang.json');

        let html = fs.readFileSync(uiPath.fsPath, 'utf8');
        const langData = fs.existsSync(langPath.fsPath) ? fs.readFileSync(langPath.fsPath, 'utf8') : '{}';
        const config = vscode.workspace.getConfiguration('gpu-heater');
        const language = config.get<string>('language', 'en');
        const autoCompleteEnabled = config.get<boolean>('autoCompleteEnabled', false);
        const baseUri = webviewView.webview.asWebviewUri(webviewFolderUri);

        html = html.replace('<head>', `<head>
            <base href="${baseUri}/">
            <meta http-equiv="Content-Security-Policy" content="
                default-src 'none';
                img-src ${webviewView.webview.cspSource} https: data:;
                style-src ${webviewView.webview.cspSource} 'unsafe-inline';
                font-src ${webviewView.webview.cspSource} data:;
                script-src ${webviewView.webview.cspSource} 'unsafe-inline';
            ">
            <script>
                window.i18nData = ${langData};
                const EXTENSION_LANGUAGE = ${JSON.stringify(language)};
                const AUTO_COMPLETE_ENABLED = ${JSON.stringify(autoCompleteEnabled)};
            </script>`);

        webviewView.webview.html = html;

        webviewView.webview.onDidReceiveMessage(async (message: any) => {
            if (message.type === 'getChatContext') {
                const editor = vscode.window.activeTextEditor;
                const scope = typeof message.scope === 'string' ? message.scope : 'auto';
                const includeFile = scope === 'auto' || scope === 'file';
                const includeWorkspace = scope === 'auto' || scope === 'workspace';
                const workspacePath = vscode.workspace.workspaceFolders?.[0].uri.fsPath || '';

                let workspaceContext = '';
                if (includeWorkspace) {
                    try {
                        workspaceContext = await collectWorkspaceContext(scope === 'workspace');
                    } catch {
                        workspaceContext = '';
                    }
                }

                webviewView.webview.postMessage({
                    type: 'chatContextResponse',
                    workspacePath,
                    activeFile: includeFile && editor ? editor.document.uri.fsPath : '',
                    activeFileName: includeFile && editor ? path.basename(editor.document.uri.fsPath) : '',
                    activeFileContent: includeFile && editor ? editor.document.getText().slice(0, 18000) : '',
                    workspaceContext
                });
            } else if (message.type === 'toggleAutoComplete') {
                await vscode.workspace.getConfiguration('gpu-heater').update(
                    'autoCompleteEnabled',
                    Boolean(message.value),
                    vscode.ConfigurationTarget.Global
                );
            } else if (message.type === 'changeExtLang') {
                await vscode.workspace.getConfiguration('gpu-heater').update(
                    'language',
                    String(message.lang || 'en'),
                    vscode.ConfigurationTarget.Global
                );
            } else if (message.type === 'apiRequest') {
                await this.handleApiRequest(message as ApiRequestMessage, webviewView.webview);
            } else if (message.type === 'apiStream') {
                await this.handleApiStream(message as ApiStreamMessage, webviewView.webview);
            } else if (message.type === 'apiCancelStream') {
                const streamId = String(message.streamId || '');
                this.activeStreams.get(streamId)?.abort();
            }
        });

    }

    private async handleApiRequest(message: ApiRequestMessage, webview: vscode.Webview): Promise<void> {
        const requestId = String(message.requestId || '');
        if (!requestId) return;

        if (!isAllowedApiPath(message.path)) {
            webview.postMessage({
                type: 'apiResponse',
                requestId,
                ok: false,
                error: 'Only GPU-Heater API paths are allowed.'
            });
            return;
        }

        try {
            const method = String(message.method || 'GET').toUpperCase();
            const headers: Record<string, string> = { Accept: 'application/json' };
            const init: RequestInit = { method, headers };

            if (message.body !== undefined && method !== 'GET' && method !== 'HEAD') {
                headers['Content-Type'] = 'application/json';
                init.body = JSON.stringify(message.body) ?? 'null';
            }

            const response = await fetch(`${getApiBaseUrl()}${message.path}`, init);
            const raw = await response.text();
            let data: unknown = raw;
            try {
                data = raw ? JSON.parse(raw) : null;
            } catch {

            }

            webview.postMessage({
                type: 'apiResponse',
                requestId,
                ok: response.ok,
                status: response.status,
                data,
                error: response.ok
                    ? undefined
                    : (data && typeof data === 'object' && 'error' in data
                        ? String((data as { error?: unknown }).error || `GPU-Heater API returned ${response.status}.`)
                        : `GPU-Heater API returned ${response.status}.`)
            });
        } catch (err) {
            const error = err instanceof Error ? err.message : String(err);
            webview.postMessage({ type: 'apiResponse', requestId, ok: false, error });
        }
    }

    private async handleApiStream(message: ApiStreamMessage, webview: vscode.Webview): Promise<void> {
        const streamId = String(message.streamId || '');
        if (!streamId) return;

        if (!isAllowedApiPath(message.path)) {
            webview.postMessage({
                type: 'apiStreamError',
                streamId,
                error: 'Only GPU-Heater API paths are allowed.'
            });
            return;
        }

        const controller = new AbortController();
        this.activeStreams.set(streamId, controller);

        try {
            const headers: Record<string, string> = { Accept: 'text/event-stream' };
            let body: string;
            if (message.contentType === 'json') {
                headers['Content-Type'] = 'application/json';
                body = JSON.stringify(message.fields || {}) ?? '{}';
            } else {
                const form = new URLSearchParams();
                for (const [key, value] of Object.entries(message.fields || {})) {
                    form.set(key, String(value));
                }
                headers['Content-Type'] = 'application/x-www-form-urlencoded;charset=UTF-8';
                body = form.toString();
            }

            const response = await fetch(`${getApiBaseUrl()}${message.path}`, {
                method: 'POST',
                headers,
                body,
                signal: controller.signal
            });

            if (!response.ok) {
                const errorBody = await response.text();
                let errorMessage = `GPU-Heater API returned ${response.status}.`;
                try {
                    const parsed = JSON.parse(errorBody) as { message?: string; error?: string };
                    errorMessage = parsed.message || parsed.error || errorMessage;
                } catch {
                    if (errorBody) errorMessage = errorBody;
                }
                webview.postMessage({ type: 'apiStreamError', streamId, error: errorMessage });
                return;
            }

            if (!response.body) {
                throw new Error('GPU-Heater returned an empty stream.');
            }

            const reader = response.body.getReader();
            const decoder = new TextDecoder('utf-8');
            while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                const chunk = decoder.decode(value, { stream: true });
                if (chunk) webview.postMessage({ type: 'apiStreamChunk', streamId, chunk });
            }

            const trailing = decoder.decode();
            if (trailing) webview.postMessage({ type: 'apiStreamChunk', streamId, chunk: trailing });
            webview.postMessage({ type: 'apiStreamDone', streamId });
        } catch (err) {
            const aborted = controller.signal.aborted || (err instanceof Error && err.name === 'AbortError');
            const error = err instanceof Error ? err.message : String(err);
            webview.postMessage({
                type: 'apiStreamError',
                streamId,
                error,
                aborted
            });
        } finally {
            this.activeStreams.delete(streamId);
        }
    }

    public sendMessageToWebview(message: unknown) {
        this._view?.webview.postMessage(message);
    }
}
