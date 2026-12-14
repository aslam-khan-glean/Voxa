import AVFoundation
import AppKit
import Darwin
import Foundation
import Speech

// macOS 26+ on-device engines. "dictation" is tuned for dictated text with punctuation,
// "speech" for long-form transcription. Both download their model once through the
// system asset store; recognition itself stays on this Mac.
@available(macOS 26.0, *)
enum ModernEngine {
    static func ensureAssets(_ modules: [any SpeechModule]) async throws {
        if let request = try await AssetInventory.assetInstallationRequest(supporting: modules) {
            try await request.downloadAndInstall()
        }
    }

    static func prepare() async throws {
        let requested = Locale(identifier: "en-US")
        guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: requested) else {
            throw NSError(domain: "Voxa", code: 1, userInfo: [NSLocalizedDescriptionKey: "English (US) is not supported by SpeechTranscriber."])
        }
        try await ensureAssets([SpeechTranscriber(locale: locale, preset: .transcription)])
    }

    static func run(url: URL, engine: String, phrases: [String]) async throws -> String {
        let requested = Locale(identifier: "en-US")
        let file = try AVAudioFile(forReading: url)
        let context = AnalysisContext()
        if !phrases.isEmpty {
            context.contextualStrings[.general] = phrases
        }
        if engine == "speech" {
            let locale = await SpeechTranscriber.supportedLocale(equivalentTo: requested) ?? requested
            let module = SpeechTranscriber(locale: locale, preset: .transcription)
            try await ensureAssets([module])
            let analyzer = SpeechAnalyzer(modules: [module])
            try await analyzer.setContext(context)
            async let text: String = module.results.reduce(into: "") { acc, result in
                if result.isFinal { acc += String(result.text.characters) }
            }
            if let end = try await analyzer.analyzeSequence(from: file) {
                try await analyzer.finalizeAndFinish(through: end)
            } else {
                await analyzer.cancelAndFinishNow()
            }
            return try await text
        }
        let locale = await DictationTranscriber.supportedLocale(equivalentTo: requested) ?? requested
        let module = DictationTranscriber(locale: locale, preset: .longDictation)
        try await ensureAssets([module])
        let analyzer = SpeechAnalyzer(modules: [module])
        try await analyzer.setContext(context)
        async let text: String = module.results.reduce(into: "") { acc, result in
            if result.isFinal { acc += String(result.text.characters) }
        }
        if let end = try await analyzer.analyzeSequence(from: file) {
            try await analyzer.finalizeAndFinish(through: end)
        } else {
            await analyzer.cancelAndFinishNow()
        }
        return try await text
    }
}

private func disclaimParentResponsibility() {
    if ProcessInfo.processInfo.environment["VOXA_TCC_DISCLAIMED"] == "1" {
        return
    }
    var attr: posix_spawnattr_t?
    posix_spawnattr_init(&attr)
    defer { posix_spawnattr_destroy(&attr) }

    typealias Disclaim = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32
    if let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_spawnattrs_setdisclaim") {
        let disclaim = unsafeBitCast(symbol, to: Disclaim.self)
        _ = disclaim(&attr, 1)
    }

    let executable = CommandLine.arguments[0]
    var argv = CommandLine.arguments.map { strdup($0) }
    argv.append(nil)
    var env = ProcessInfo.processInfo.environment.map { strdup("\($0.key)=\($0.value)") }
    env.append(strdup("VOXA_TCC_DISCLAIMED=1"))
    env.append(nil)
    defer {
        argv.forEach { free($0) }
        env.forEach { free($0) }
    }

    var pid: pid_t = 0
    let spawned = argv.withUnsafeMutableBufferPointer { argvBuf in
        env.withUnsafeMutableBufferPointer { envBuf in
            posix_spawn(&pid, executable, nil, &attr, argvBuf.baseAddress, envBuf.baseAddress)
        }
    }
    guard spawned == 0 else { return }
    var status: Int32 = 0
    waitpid(pid, &status, 0)
    let waitCode = status & 0x7F
    if waitCode == 0 {
        exit((status >> 8) & 0xFF)
    }
    if waitCode != 0x7F {
        exit(128 + waitCode)
    }
    exit(1)
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var recognizer: SFSpeechRecognizer?
    private var task: SFSpeechRecognitionTask?

    func applicationDidFinishLaunching(_ notification: Notification) {
        UserDefaults.standard.set(["en-US", "en"], forKey: "AppleLanguages")
        UserDefaults.standard.set("en_US", forKey: "AppleLocale")

        let args = CommandLine.arguments
        if args.count >= 2, args[1] == "--prepare" {
            guard #available(macOS 26.0, *) else {
                fputs("legacy\n", stdout)
                NSApp.terminate(nil)
                return
            }
            Task {
                do {
                    try await ModernEngine.prepare()
                    fputs("speech\n", stdout)
                } catch {
                    fputs("legacy\n", stdout)
                    fputs(error.localizedDescription + "\n", stderr)
                }
                fflush(stdout)
                await MainActor.run { NSApp.terminate(nil) }
            }
            return
        }
        if args.count >= 2, args[1] == "--auth-status" || args[1] == "--request-auth" {
            func name(_ status: SFSpeechRecognizerAuthorizationStatus) -> String {
                switch status {
                case .authorized: return "authorized"
                case .denied: return "denied"
                case .restricted: return "restricted"
                case .notDetermined: return "not-determined"
                @unknown default: return "unknown"
                }
            }
            func finish(_ status: SFSpeechRecognizerAuthorizationStatus) {
                fputs(name(status) + "\n", stdout)
                fflush(stdout)
                NSApp.terminate(nil)
            }
            let current = SFSpeechRecognizer.authorizationStatus()
            if args[1] == "--request-auth", current == .notDetermined {
                SFSpeechRecognizer.requestAuthorization { status in
                    DispatchQueue.main.async { finish(status) }
                }
            } else {
                finish(current)
            }
            return
        }
        guard args.count >= 2 else {
            fputs("usage: voxa-transcribe <wav-path> [locale] [outfile] [context-file]\n", stderr)
            NSApp.terminate(nil)
            return
        }
        let wavURL = URL(fileURLWithPath: args[1])
        let outPath = args.count >= 4 ? args[3] : ""
        let contextPath = args.count >= 5 ? args[4] : ""
        let requestedEngine = ProcessInfo.processInfo.environment["VOXA_ENGINE"] ?? "auto"
        var usedEngine = requestedEngine == "auto" ? "speech" : requestedEngine
        var fallbackReason = ""
        var errorDetail = ""

        // Diagnostics only: which engine ran and why. Never contains audio or transcript text.
        func writeMeta(ok: Bool) {
            guard !outPath.isEmpty else { return }
            let meta: [String: Any] = ["engine": usedEngine, "requested": requestedEngine, "fallback": fallbackReason, "error": errorDetail, "ok": ok]
            if let data = try? JSONSerialization.data(withJSONObject: meta) {
                try? data.write(to: URL(fileURLWithPath: outPath + ".meta"))
            }
        }

        func succeed(_ text: String) {
            fputs(text + "\n", stdout)
            fflush(stdout)
            writeMeta(ok: true)
            if !outPath.isEmpty {
                try? text.write(toFile: outPath, atomically: true, encoding: .utf8)
            }
            NSApp.terminate(nil)
        }

        func fail(_ message: String) {
            fputs(message + "\n", stderr)
            writeMeta(ok: false)
            if !outPath.isEmpty {
                try? ("ERROR: " + message).write(toFile: outPath, atomically: true, encoding: .utf8)
            }
            NSApp.terminate(nil)
        }

        func latinize(_ text: String) -> String {
            let cf = NSMutableString(string: text)
            CFStringTransform(cf, nil, kCFStringTransformToLatin, false)
            CFStringTransform(cf, nil, kCFStringTransformStripCombiningMarks, false)
            CFStringTransform(cf, nil, kCFStringTransformStripDiacritics, false)
            let scaled = (cf as String)
                .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            return scaled.replacingOccurrences(
                of: "\\bhalo\\b",
                with: "hello",
                options: [.regularExpression, .caseInsensitive]
            )
        }

        func isLatinLetter(_ char: Character) -> Bool {
            char.unicodeScalars.allSatisfy { scalar in
                switch scalar.value {
                case 0x0041...0x005A, 0x0061...0x007A,
                     0x00C0...0x024F, 0x1E00...0x1EFF,
                     0x2C60...0x2C7F, 0xA720...0xA7FF:
                    return true
                default:
                    return false
                }
            }
        }

        func mostlyLatin(_ text: String) -> Bool {
            let letters = text.filter(\.isLetter)
            guard !letters.isEmpty else { return true }
            let latin = letters.filter(isLatinLetter)
            return Double(latin.count) / Double(letters.count) >= 0.85
        }

        func englishText(_ text: String) -> String {
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if mostlyLatin(trimmed) { return trimmed }
            return latinize(trimmed)
        }

        func contextPhrases() -> [String] {
            guard !contextPath.isEmpty,
                  let blob = try? String(contentsOfFile: contextPath, encoding: .utf8)
            else { return [] }
            return blob
                .split(whereSeparator: \.isNewline)
                .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                .filter { !$0.isEmpty }
        }

        func transcribe() {
            guard let rec = SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
                    ?? SFSpeechRecognizer(locale: Locale(identifier: "en_US"))
                    ?? SFSpeechRecognizer(locale: Locale(identifier: "en-IN"))
            else {
                fail("English speech recognition is not available on this Mac.")
                return
            }
            guard rec.isAvailable else {
                fail("macOS English speech recognition is not available right now.")
                return
            }
            self.recognizer = rec
            // Audio must never leave this Mac, so there is no server fallback.
            guard rec.supportsOnDeviceRecognition else {
                fail("On-device English speech recognition is not available. Turn on Dictation in System Settings → Keyboard → Dictation, set the language to English (US), then try again.")
                return
            }
            let request = SFSpeechURLRecognitionRequest(url: wavURL)
            request.shouldReportPartialResults = false
            request.taskHint = .dictation
            request.requiresOnDeviceRecognition = true
            if #available(macOS 13.0, *) {
                request.addsPunctuation = true
            }
            let phrases = contextPhrases()
            if !phrases.isEmpty {
                request.contextualStrings = phrases
            }
            self.task = rec.recognitionTask(with: request) { result, error in
                if let error {
                    let message = error.localizedDescription
                    let ns = error as NSError
                    errorDetail = "\(ns.domain) \(ns.code): \(String(message.prefix(160)))"
                    if message.range(of: "siri|dictation|disabled", options: [.regularExpression, .caseInsensitive]) != nil {
                        fail("Turn on Dictation in System Settings → Keyboard → Dictation, set the language to English (US), then try again.")
                        return
                    }
                    if message.range(of: "no speech", options: [.regularExpression, .caseInsensitive]) != nil {
                        fail("I didn't catch that. Speak a little longer, then pause.")
                        return
                    }
                    fail(message)
                    return
                }
                guard let result, result.isFinal else { return }
                let text = englishText(result.bestTranscription.formattedString)
                if text.isEmpty {
                    fail("I didn't catch that. Speak a little longer, then pause.")
                } else {
                    succeed(text)
                }
            }
        }

        func runLegacy(reason: String) {
            usedEngine = "legacy"
            fallbackReason = reason
            transcribe()
        }

        // "auto" uses SpeechTranscriber (measured most accurate and fastest on the Voxa eval
        // set) and falls back to the older on-device recognizer if it cannot run.
        func transcribeSelected() {
            if requestedEngine == "legacy" {
                transcribe()
                return
            }
            guard #available(macOS 26.0, *) else {
                runLegacy(reason: "macos-before-26")
                return
            }
            let phrases = contextPhrases()
            let engine = requestedEngine == "auto" ? "speech" : requestedEngine
            Task {
                do {
                    let text = englishText(try await ModernEngine.run(url: wavURL, engine: engine, phrases: phrases))
                    await MainActor.run {
                        if text.isEmpty {
                            fail("I didn't catch that. Speak a little longer, then pause.")
                        } else {
                            succeed(text)
                        }
                    }
                } catch {
                    let reason = error.localizedDescription
                    await MainActor.run {
                        if requestedEngine == "auto" {
                            runLegacy(reason: String(reason.prefix(160)))
                        } else {
                            fail("ENGINE(\(engine)): \(reason)")
                        }
                    }
                }
            }
        }

        switch SFSpeechRecognizer.authorizationStatus() {
        case .authorized:
            transcribeSelected()
        case .denied, .restricted:
            fail("Enable Speech Recognition for Voxa in System Settings → Privacy & Security → Speech Recognition.")
        case .notDetermined:
            SFSpeechRecognizer.requestAuthorization { status in
                DispatchQueue.main.async {
                    if status == .authorized {
                        transcribeSelected()
                    } else {
                        fail("Enable Speech Recognition for Voxa in System Settings → Privacy & Security → Speech Recognition.")
                    }
                }
            }
        @unknown default:
            fail("Speech recognition is not authorized.")
        }
    }
}

disclaimParentResponsibility()

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
