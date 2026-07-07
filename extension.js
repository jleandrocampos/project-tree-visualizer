const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

/**
 * Activates the extension.
 * @param {vscode.ExtensionContext} context
 */
function activate(context) {
    console.log('Project Tree Visualizer is now active!');

    let disposable = vscode.commands.registerCommand('project-tree-visualizer.visualize', async (uri) => {
        const workspaceFolders = vscode.workspace.workspaceFolders || [];
        
        if (workspaceFolders.length === 0) {
            vscode.window.showErrorMessage('Nenhuma pasta de projeto aberta no workspace.');
            return;
        }

        // Determine initial target path based on click context
        let initialTargetPath = '';
        if (uri && uri.fsPath) {
            initialTargetPath = uri.fsPath;
        } else {
            // Default to 'all' if there are multiple roots, or the single root
            initialTargetPath = workspaceFolders.length > 1 ? 'all' : workspaceFolders[0].uri.fsPath;
        }

        // Active path state for this panel
        let activeTargetPath = initialTargetPath;

        const rootName = activeTargetPath === 'all' 
            ? 'Workspace Consolidado' 
            : path.basename(activeTargetPath);
        
        // Create Webview Panel
        const panel = vscode.window.createWebviewPanel(
            'projectTreeVisualizer',
            `Árvore: ${rootName}`,
            vscode.ViewColumn.One,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [
                    vscode.Uri.file(context.extensionPath)
                ]
            }
        );

        // Get path to webview.html
        const htmlPath = path.join(context.extensionPath, 'webview.html');
        let htmlContent = fs.readFileSync(htmlPath, 'utf8');

        // Set the webview's HTML
        panel.webview.html = htmlContent;

        // Function to scan and send project data
        const scanAndSendData = async (currentPath) => {
            try {
                panel.webview.postMessage({ type: 'setLoading', loading: true });
                const stats = {
                    totalFiles: 0,
                    totalFolders: 0,
                    totalSize: 0,
                    fileTypes: {},
                    largestFiles: []
                };

                let treeData;
                let displayRootName = '';
                let displayRootPath = '';

                if (currentPath === 'all') {
                    displayRootName = 'Workspace Consolidado';
                    displayRootPath = 'Multi-root Workspace';
                    
                    treeData = {
                        name: displayRootName,
                        path: 'all',
                        relativePath: '',
                        type: 'directory',
                        size: 0,
                        children: []
                    };

                    for (const folder of workspaceFolders) {
                        const folderTree = await buildTree(folder.uri.fsPath, folder.uri.fsPath, stats);
                        if (folderTree) {
                            treeData.children.push(folderTree);
                        }
                    }
                } else {
                    displayRootName = path.basename(currentPath);
                    displayRootPath = currentPath;
                    treeData = await buildTree(currentPath, currentPath, stats);
                }

                // Update tab title dynamically based on selection
                panel.title = `Árvore: ${displayRootName}`;

                // Build options list for dropdown
                const folderList = workspaceFolders.map(folder => ({
                    name: folder.name,
                    path: folder.uri.fsPath
                }));

                panel.webview.postMessage({
                    type: 'setData',
                    data: treeData,
                    stats: stats,
                    rootName: displayRootName,
                    rootPath: displayRootPath,
                    workspaceFolders: folderList,
                    currentFolder: currentPath
                });
            } catch (error) {
                vscode.window.showErrorMessage(`Erro ao escanear: ${error.message}`);
                panel.webview.postMessage({ type: 'setError', error: error.message });
            }
        };

        // Listen for messages from webview
        panel.webview.onDidReceiveMessage(async (message) => {
            switch (message.type) {
                case 'ready':
                    await scanAndSendData(activeTargetPath);
                    break;
                case 'changeFolder':
                    activeTargetPath = message.targetPath;
                    await scanAndSendData(activeTargetPath);
                    break;
                case 'refresh':
                    await scanAndSendData(activeTargetPath);
                    vscode.window.showInformationMessage('Estrutura do projeto atualizada!');
                    break;
                case 'openFile':
                    const filePath = message.filePath;
                    try {
                        const fileUri = vscode.Uri.file(filePath);
                        const document = await vscode.workspace.openTextDocument(fileUri);
                        await vscode.window.showTextDocument(document);
                    } catch (err) {
                        vscode.window.showErrorMessage(`Não foi possível abrir o arquivo: ${err.message}`);
                    }
                    break;
                case 'log':
                    console.log(`[Webview Log] ${message.text}`);
                    break;
            }
        }, undefined, context.subscriptions);
    });

    context.subscriptions.push(disposable);
}

// Ignores common build/config/vendor directories to keep scanning fast and memory usage low
const IGNORE_DIRS = new Set([
    'node_modules',
    '.git',
    'vendor',
    '.idea',
    '.vscode',
    'dist',
    'build',
    'storage', // Laravel
    'bootstrap/cache', // Laravel
    'tmp',
    'temp',
    'bower_components',
    '.DS_Store',
    'thumbs.db',
    '.next',
    '.nuxt',
    'out',
    'bin',
    'obj',
    'target', // Cargo/Rust
    'pub-cache',
    '__pycache__', // Python
    '.venv', // Python
    'venv', // Python
    'env', // Python
    '.gradle', // Gradle
    '.mvn' // Maven
]);

/**
 * Builds the tree representation recursively.
 * @param {string} currentPath 
 * @param {string} rootPath 
 * @param {object} stats 
 * @param {number} depth 
 * @returns {Promise<object|null>}
 */
async function buildTree(currentPath, rootPath, stats, depth = 0) {
    // Prevent infinite loops or scanning too deep
    if (depth > 12) return null;

    let stat;
    try {
        stat = fs.statSync(currentPath);
    } catch (e) {
        return null; // File might be missing or permission denied
    }

    const name = path.basename(currentPath);
    const relativePath = path.relative(rootPath, currentPath);

    if (stat.isDirectory()) {
        if (IGNORE_DIRS.has(name) || name.startsWith('.')) {
            // Ignore hidden folders (except root if it starts with dot) and ignore list
            if (depth > 0) return null;
        }

        stats.totalFolders++;

        let childrenNames = [];
        try {
            childrenNames = fs.readdirSync(currentPath);
        } catch (e) {
            return null; // Permission error
        }

        const children = [];
        // Sort directories first, then files alphabetically
        const childrenWithStats = childrenNames.map(childName => {
            const childPath = path.join(currentPath, childName);
            let childStat;
            try {
                childStat = fs.statSync(childPath);
            } catch (e) {
                childStat = null;
            }
            return { name: childName, path: childPath, isDir: childStat ? childStat.isDirectory() : false };
        });

        childrenWithStats.sort((a, b) => {
            if (a.isDir && !b.isDir) return -1;
            if (!a.isDir && b.isDir) return 1;
            return a.name.localeCompare(b.name);
        });

        // Limit the number of children to avoid UI freezing for massive dirs
        const maxChildren = 400;
        let truncated = false;
        let childrenToProcess = childrenWithStats;
        if (childrenWithStats.length > maxChildren) {
            childrenToProcess = childrenWithStats.slice(0, maxChildren);
            truncated = true;
        }

        for (const child of childrenToProcess) {
            const childNode = await buildTree(child.path, rootPath, stats, depth + 1);
            if (childNode) {
                children.push(childNode);
            }
        }

        if (truncated) {
            children.push({
                name: `... (${childrenWithStats.length - maxChildren} mais itens)`,
                path: path.join(currentPath, '_truncated_'),
                relativePath: path.join(relativePath, '_truncated_'),
                type: 'truncated',
                size: 0,
                extension: ''
            });
        }

        return {
            name: name || rootPath,
            path: currentPath,
            relativePath: relativePath,
            type: 'directory',
            size: stat.size,
            children: children
        };
    } else {
        // File processing
        if (name === '.DS_Store' || name === 'Thumbs.db') {
            return null;
        }

        stats.totalFiles++;
        stats.totalSize += stat.size;

        const ext = path.extname(name).toLowerCase();
        stats.fileTypes[ext] = (stats.fileTypes[ext] || 0) + 1;

        // Keep track of the top 10 largest files
        stats.largestFiles.push({
            name: name,
            path: currentPath,
            relativePath: relativePath,
            size: stat.size
        });
        stats.largestFiles.sort((a, b) => b.size - a.size);
        if (stats.largestFiles.length > 10) {
            stats.largestFiles.pop();
        }

        return {
            name: name,
            path: currentPath,
            relativePath: relativePath,
            type: 'file',
            size: stat.size,
            extension: ext
        };
    }
}

function deactivate() {}

module.exports = {
    activate,
    deactivate
};
