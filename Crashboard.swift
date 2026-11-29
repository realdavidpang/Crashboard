import AppKit
import CryptoKit
import Darwin
import Foundation
import WebKit

private let assetScheme = "crashboard"
private let assetHost = "board"
private let dataLimit = 32 * 1024 * 1024

enum DesktopError: LocalizedError {
    case invalidRequest, unavailable, invalidResponse, invalidConfiguration, locked, storage

    var errorDescription: String? {
        switch self {
        case .invalidRequest: return "Crashboard received an invalid app request."
        case .unavailable: return "The sync backend is unreachable. Check your network and SSH configuration."
        case .invalidResponse: return "The sync backend returned an unreadable response."
        case .invalidConfiguration: return "The Crashboard config needs an SSH target such as board-server or user@example.net."
        case .locked: return "Crashboard is already running with this local board."
        case .storage: return "Crashboard could not open its local board."
        }
    }
}

final class BoardFiles {
    let file: URL
    private let lock: Int32

    init(folder: URL) throws {
        try FileManager.default.createDirectory(
            at: folder, withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        file = folder.appendingPathComponent("board.json")
        let descriptor = Darwin.open(folder.appendingPathComponent("board.lock").path, O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
        guard descriptor >= 0 else { throw DesktopError.storage }
        guard flock(descriptor, LOCK_EX | LOCK_NB) == 0 else {
            close(descriptor)
            throw DesktopError.locked
        }
        lock = descriptor
    }

    deinit { close(lock) }

    func read() throws -> String {
        guard FileManager.default.fileExists(atPath: file.path) else { return "" }
        return try String(contentsOf: file, encoding: .utf8)
    }

    func write(_ contents: String) throws {
        guard contents.utf8.count <= dataLimit else { throw DesktopError.invalidRequest }
        try Data(contents.utf8).write(to: file, options: .atomic)
    }
}

struct BoardConfiguration: Decodable {
    var sshTarget: String?

    static func load(from folder: URL) throws -> BoardConfiguration {
        let file = folder.appendingPathComponent("config.json")
        guard FileManager.default.fileExists(atPath: file.path) else { return BoardConfiguration() }
        guard let configuration = try? JSONDecoder().decode(Self.self, from: Data(contentsOf: file)) else {
            throw DesktopError.invalidConfiguration
        }
        if let target = configuration.sshTarget,
           target.range(of: #"^[a-zA-Z0-9][a-zA-Z0-9.@:_-]{0,252}$"#, options: .regularExpression) == nil {
            throw DesktopError.invalidConfiguration
        }
        return configuration
    }

    var cacheName: String {
        guard let target = sshTarget else { return "local" }
        return SHA256.hash(data: Data(target.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}

struct SSHBackend {
    let host: String

    func request(_ input: String) throws -> String {
        guard input.utf8.count <= dataLimit else { throw DesktopError.invalidRequest }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/ssh")
        process.arguments = [
            "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=5",
            "-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=2",
            host, #"exec python3 -I "$HOME/.local/lib/crashboard/backend.py""#
        ]
        let output = Pipe()
        let incoming = Pipe()
        process.standardInput = incoming
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        do {
            try process.run()
        } catch {
            throw DesktopError.unavailable
        }
        let termination = DispatchWorkItem {
            if process.isRunning { process.terminate() }
        }
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 35, execute: termination)
        defer { termination.cancel() }
        let writer = incoming.fileHandleForWriting
        // Drain output while submitting input so neither pipe can block the other.
        DispatchQueue.global(qos: .utility).async {
            try? writer.write(contentsOf: Data(input.utf8))
            try? writer.close()
        }
        let response = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { throw DesktopError.unavailable }
        guard response.count <= dataLimit,
              let responseText = String(data: response, encoding: .utf8),
              (try? JSONSerialization.jsonObject(with: response)) is [String: Any] else {
            throw DesktopError.invalidResponse
        }
        return responseText
    }
}

final class DesktopBridge: NSObject, WKScriptMessageHandlerWithReply {
    let files: BoardFiles
    let backend: SSHBackend?
    private let disk = DispatchQueue(label: "crashboard.disk")
    private let network = DispatchQueue(label: "crashboard.sync", qos: .utility)

    init(files: BoardFiles, backend: SSHBackend?) {
        self.files = files
        self.backend = backend
    }

    func userContentController(
        _ controller: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        guard message.frameInfo.isMainFrame,
              message.frameInfo.request.url?.scheme == assetScheme,
              message.frameInfo.request.url?.host == assetHost,
              let request = message.body as? [String: String],
              let action = request["action"] else {
            replyHandler(nil, DesktopError.invalidRequest.localizedDescription)
            return
        }
        let payload = request["payload"] ?? ""
        let queue = action == "backend" ? network : disk
        queue.async { [self] in
            let result = Result {
                switch action {
                case "read": return try files.read()
                case "write":
                    try files.write(payload)
                    return ""
                case "backend":
                    guard let backend else { throw DesktopError.invalidConfiguration }
                    return try backend.request(payload)
                default: throw DesktopError.invalidRequest
                }
            }
            DispatchQueue.main.async {
                switch result {
                case .success(let response): replyHandler(response, nil)
                case .failure(let error): replyHandler(nil, error.localizedDescription)
                }
            }
        }
    }
}

final class BoardAssets: NSObject, WKURLSchemeHandler {
    private let folder: URL
    private let types = ["html": "text/html", "css": "text/css", "js": "text/javascript"]

    init(folder: URL) { self.folder = folder }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, url.host == assetHost else {
            task.didFailWithError(URLError(.badURL))
            return
        }
        let name = url.path == "/" ? "index.html" : url.lastPathComponent
        let asset = folder.appendingPathComponent(name)
        guard url.path == "/" || url.path == "/" + name,
              let mime = types[asset.pathExtension],
              let content = try? Data(contentsOf: asset) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let response = URLResponse(url: url, mimeType: mime, expectedContentLength: content.count,
                                   textEncodingName: "utf-8")
        task.didReceive(response)
        task.didReceive(content)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    private var window: NSWindow?
    private var webView: WKWebView?
    private var bridge: DesktopBridge?
    private let entry = URL(string: "crashboard://board/")!

    func applicationDidFinishLaunching(_ notification: Notification) {
        let manager = FileManager.default
        do {
            let resources = Bundle.main.resourceURL!
            let support = try manager.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                          appropriateFor: nil, create: true)
            let override = ProcessInfo.processInfo.environment["CRASHBOARD_DATA_DIR"]
            let folder = override.map { URL(fileURLWithPath: $0, isDirectory: true) }
                ?? support.appendingPathComponent("Crashboard", isDirectory: true)
            try manager.createDirectory(at: folder, withIntermediateDirectories: true,
                                        attributes: [.posixPermissions: 0o700])
            let settings = try BoardConfiguration.load(from: folder)
            let cache = folder.appendingPathComponent("Boards", isDirectory: true)
                .appendingPathComponent(settings.cacheName, isDirectory: true)
            let backend = settings.sshTarget.map { SSHBackend(host: $0) }
            let bridge = DesktopBridge(files: try BoardFiles(folder: cache), backend: backend)
            self.bridge = bridge
            let config = WKWebViewConfiguration()
            config.userContentController.addUserScript(WKUserScript(
                source: "window.crashboardSyncConfigured = " + (backend == nil ? "false" : "true"),
                injectionTime: .atDocumentStart, forMainFrameOnly: true
            ))
            config.websiteDataStore = .nonPersistent()
            config.setURLSchemeHandler(BoardAssets(folder: resources.appendingPathComponent("Web")), forURLScheme: assetScheme)
            config.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: "desktop")
            let view = WKWebView(frame: .zero, configuration: config)
            view.navigationDelegate = self
            view.uiDelegate = self
            let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 850),
                                  styleMask: [.titled, .closable, .miniaturizable, .resizable],
                                  backing: .buffered, defer: false)
            window.title = "Crashboard"
            window.minSize = NSSize(width: 620, height: 480)
            window.collectionBehavior.insert(.fullScreenPrimary)
            window.contentView = view
            window.center()
            self.window = window
            self.webView = view
            configureMenu()
            view.load(URLRequest(url: entry))
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        } catch {
            let alert = NSAlert(error: error)
            alert.runModal()
            NSApp.terminate(nil)
        }
    }

    private func configureMenu() {
        let menu = NSMenu()
        let appMenu = NSMenu()
        menu.addItem(withTitle: "Crashboard", action: nil, keyEquivalent: "").submenu = appMenu
        appMenu.addItem(withTitle: "About Crashboard", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Quit Crashboard", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        let edit = NSMenu(title: "Edit")
        menu.addItem(withTitle: "Edit", action: nil, keyEquivalent: "").submenu = edit
        for (title, action, key) in [("Undo", "undo:", "z"), ("Cut", "cut:", "x"),
                                    ("Copy", "copy:", "c"), ("Paste", "paste:", "v"),
                                    ("Select All", "selectAll:", "a")] {
            edit.addItem(withTitle: title, action: Selector(action), keyEquivalent: key)
        }

        let board = NSMenu(title: "Board")
        menu.addItem(withTitle: "Board", action: nil, keyEquivalent: "").submenu = board
        board.addItem(withTitle: "New Task", action: #selector(newTask), keyEquivalent: "n").target = self
        board.addItem(withTitle: "Sync Now", action: #selector(syncNow), keyEquivalent: "r").target = self
        NSApp.mainMenu = menu
    }

    @objc private func newTask() { webView?.evaluateJavaScript("document.querySelector('#add-task')?.click()") }
    @objc private func syncNow() { webView?.evaluateJavaScript("window.crashboard?.sync()") }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if url.scheme == assetScheme && url.host == assetHost && action.targetFrame?.isMainFrame == true {
            return decisionHandler(.allow)
        }
        if action.navigationType == .linkActivated { openLink(url) }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if action.navigationType == .linkActivated, let url = action.request.url { openLink(url) }
        return nil
    }

    private func openLink(_ url: URL) {
        guard ["http", "https"].contains(url.scheme?.lowercased() ?? "") else { return }
        NSWorkspace.shared.open(url)
    }
}

signal(SIGPIPE, SIG_IGN)
let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
