import AppKit
import Carbon.HIToolbox
import CoreGraphics
import IOKit.hid

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var lastHold = ""
    private var tap: CFMachPort?

    func applicationDidFinishLaunching(_ notification: Notification) {
        if installTap() {
            emit(["ready": true, "tap": true])
        } else {
            // Without Input Monitoring the tap cannot be created. Ask macOS once (this adds
            // Voxa to the Input Monitoring list), fall back to the NSEvent monitor, and keep
            // retrying so access granted later takes effect without a restart.
            _ = IOHIDRequestAccess(kIOHIDRequestTypeListenEvent)
            installFallback()
            emit(["warn": "fallback-monitor"])
            emit(["ready": true, "tap": false])
            retryTimer = Timer.scheduledTimer(withTimeInterval: 2.0, repeats: true) { [weak self] timer in
                guard let self, self.installTap() else { return }
                timer.invalidate()
                self.fallbackMonitors.forEach { NSEvent.removeMonitor($0) }
                self.fallbackMonitors.removeAll()
                self.emit(["tap": true])
            }
        }
        startFlagsWatchdog()
    }

    private var retryTimer: Timer?
    private var fallbackMonitors: [Any] = []

    // Event taps can miss a key-up (secure input fields, app switches, sleep). While a
    // modifier is believed held, re-read the real hardware state so a release is never lost.
    private func startFlagsWatchdog() {
        Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            guard let self, !self.lastHold.isEmpty else { return }
            let flags = CGEventSource.flagsState(.combinedSessionState)
            let live = self.combo(from: flags)
            let held = Set(self.lastHold.split(separator: "+").filter { $0 != "fn" })
            let now = Set(live.split(separator: "+").filter { $0 != "fn" })
            if !held.isSubset(of: now) { self.noteHold(live) }
        }
    }

    private func installTap() -> Bool {
        let mask =
            (UInt64(1) << CGEventType.flagsChanged.rawValue) |
            (UInt64(1) << CGEventType.keyDown.rawValue) |
            (UInt64(1) << CGEventType.leftMouseDown.rawValue) |
            (UInt64(1) << CGEventType.rightMouseDown.rawValue) |
            (UInt64(1) << CGEventType.otherMouseDown.rawValue)
        let refcon = Unmanaged.passUnretained(self).toOpaque()
        guard let tap = CGEvent.tapCreate(
            tap: .cgSessionEventTap,
            place: .headInsertEventTap,
            options: .listenOnly,
            eventsOfInterest: CGEventMask(mask),
            callback: { _, type, event, refcon in
                guard let refcon else { return Unmanaged.passUnretained(event) }
                let delegate = Unmanaged<AppDelegate>.fromOpaque(refcon).takeUnretainedValue()
                return delegate.handleTap(type: type, event: event)
            },
            userInfo: refcon
        ) else {
            return false
        }
        self.tap = tap
        let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
        CFRunLoopAddSource(CFRunLoopGetCurrent(), source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        return true
    }

    private func installFallback() {
        if let global = NSEvent.addGlobalMonitorForEvents(matching: [.flagsChanged, .keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown], handler: { [weak self] event in
            self?.handleNSEvent(event)
        }) { fallbackMonitors.append(global) }
        if let local = NSEvent.addLocalMonitorForEvents(matching: [.flagsChanged, .keyDown], handler: { [weak self] event in
            self?.handleNSEvent(event)
            return event
        }) { fallbackMonitors.append(local) }
    }

    private func combo(from flags: CGEventFlags) -> String {
        var parts: [String] = []
        if flags.contains(.maskCommand) { parts.append("cmd") }
        if flags.contains(.maskControl) { parts.append("ctrl") }
        if flags.contains(.maskAlternate) { parts.append("alt") }
        if flags.contains(.maskShift) { parts.append("shift") }
        if flags.contains(.maskSecondaryFn) { parts.append("fn") }
        return parts.joined(separator: "+")
    }

    private func combo(from flags: NSEvent.ModifierFlags) -> String {
        var parts: [String] = []
        if flags.contains(.command) { parts.append("cmd") }
        if flags.contains(.control) { parts.append("ctrl") }
        if flags.contains(.option) { parts.append("alt") }
        if flags.contains(.shift) { parts.append("shift") }
        if flags.contains(.function) { parts.append("fn") }
        return parts.joined(separator: "+")
    }

    private func keyName(_ keyCode: UInt16) -> String? {
        let letters: [UInt16: String] = [
            UInt16(kVK_ANSI_A): "a", UInt16(kVK_ANSI_B): "b", UInt16(kVK_ANSI_C): "c",
            UInt16(kVK_ANSI_D): "d", UInt16(kVK_ANSI_E): "e", UInt16(kVK_ANSI_F): "f",
            UInt16(kVK_ANSI_G): "g", UInt16(kVK_ANSI_H): "h", UInt16(kVK_ANSI_I): "i",
            UInt16(kVK_ANSI_J): "j", UInt16(kVK_ANSI_K): "k", UInt16(kVK_ANSI_L): "l",
            UInt16(kVK_ANSI_M): "m", UInt16(kVK_ANSI_N): "n", UInt16(kVK_ANSI_O): "o",
            UInt16(kVK_ANSI_P): "p", UInt16(kVK_ANSI_Q): "q", UInt16(kVK_ANSI_R): "r",
            UInt16(kVK_ANSI_S): "s", UInt16(kVK_ANSI_T): "t", UInt16(kVK_ANSI_U): "u",
            UInt16(kVK_ANSI_V): "v", UInt16(kVK_ANSI_W): "w", UInt16(kVK_ANSI_X): "x",
            UInt16(kVK_ANSI_Y): "y", UInt16(kVK_ANSI_Z): "z",
            UInt16(kVK_ANSI_0): "0", UInt16(kVK_ANSI_1): "1", UInt16(kVK_ANSI_2): "2",
            UInt16(kVK_ANSI_3): "3", UInt16(kVK_ANSI_4): "4", UInt16(kVK_ANSI_5): "5",
            UInt16(kVK_ANSI_6): "6", UInt16(kVK_ANSI_7): "7", UInt16(kVK_ANSI_8): "8",
            UInt16(kVK_ANSI_9): "9",
            UInt16(kVK_Space): "space",
            UInt16(kVK_Return): "enter",
            UInt16(kVK_Tab): "tab",
        ]
        return letters[keyCode]
    }

    private func noteHold(_ hold: String) {
        if hold == lastHold { return }
        lastHold = hold
        emit(["mods": hold])
    }

    private func handleTap(type: CGEventType, event: CGEvent) -> Unmanaged<CGEvent>? {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
            return Unmanaged.passUnretained(event)
        }
        if type == .leftMouseDown || type == .rightMouseDown || type == .otherMouseDown {
            if !lastHold.isEmpty { emit(["mouse": true]) }
            return Unmanaged.passUnretained(event)
        }
        let keyCode = UInt16(event.getIntegerValueField(.keyboardEventKeycode))
        let flags = event.flags
        if type == .flagsChanged {
            var hold = combo(from: flags)
            if keyCode == 63, flags.contains(.maskSecondaryFn), !hold.split(separator: "+").contains(where: { $0 == "fn" }) {
                hold = hold.isEmpty ? "fn" : hold + "+fn"
            }
            noteHold(hold)
            return Unmanaged.passUnretained(event)
        }
        if type == .keyDown {
            if keyCode == UInt16(kVK_Escape) {
                emit(["escape": true])
            } else if let name = keyName(keyCode) {
                emit(["key": name, "hold": lastHold])
            } else if !lastHold.isEmpty {
                emit(["key": "other", "hold": lastHold])
            }
        }
        return Unmanaged.passUnretained(event)
    }

    private func handleNSEvent(_ event: NSEvent) {
        let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        if event.type == .leftMouseDown || event.type == .rightMouseDown || event.type == .otherMouseDown {
            if !lastHold.isEmpty { emit(["mouse": true]) }
            return
        }
        if event.type == .flagsChanged {
            var hold = combo(from: flags)
            if event.keyCode == 63, flags.contains(.function), !hold.split(separator: "+").contains(where: { $0 == "fn" }) {
                hold = hold.isEmpty ? "fn" : hold + "+fn"
            }
            noteHold(hold)
            return
        }
        if event.type == .keyDown {
            if event.keyCode == UInt16(kVK_Escape) {
                emit(["escape": true])
            } else if let name = keyName(event.keyCode) {
                emit(["key": name, "hold": lastHold])
            } else if !lastHold.isEmpty {
                emit(["key": "other", "hold": lastHold])
            }
        }
    }

    private func emit(_ payload: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(payload),
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let line = String(data: data, encoding: .utf8)
        else { return }
        fputs(line + "\n", stdout)
        fflush(stdout)
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
