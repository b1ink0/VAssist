import ApplicationServices
import AppKit
import Foundation

func send(_ message: [String: Any]) {
    guard var data = try? JSONSerialization.data(withJSONObject: message) else { return }
    data.append(10)
    FileHandle.standardOutput.write(data)
}

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value
}

struct Selection {
    let element: AXUIElement
    let range: CFRange
    let text: String
    let pid: pid_t
    let bounds: CGRect?
    let editable: Bool
    let value: String
}

func capture() -> Selection? {
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, 0.5)
    guard let focused = attribute(system, kAXFocusedUIElementAttribute),
          CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
    let element = focused as! AXUIElement
    AXUIElementSetMessagingTimeout(element, 0.5)
    guard let role = attribute(element, kAXRoleAttribute) as? String,
          role != "AXSecureTextField",
          attribute(element, kAXSubroleAttribute) as? String != "AXSecureTextField",
          let text = attribute(element, kAXSelectedTextAttribute) as? String,
          !text.isEmpty, text.utf16.count <= 8000, !text.utf8.contains(0) else { return nil }
    let fullValue = attribute(element, kAXValueAttribute) as? String
    let value = fullValue ?? ""

    var pid: pid_t = 0
    guard AXUIElementGetPid(element, &pid) == .success, pid > 0 else { return nil }
    var settable: DarwinBoolean = false
    let canSet = AXUIElementIsAttributeSettable(element, kAXSelectedTextAttribute as CFString, &settable) == .success
    var range = CFRange(location: -1, length: 0)
    var bounds: CGRect?
    if let value = attribute(element, kAXSelectedTextRangeAttribute), CFGetTypeID(value) == AXValueGetTypeID(),
       AXValueGetValue(value as! AXValue, .cfRange, &range) {
        var rectValue: CFTypeRef?
        if AXUIElementCopyParameterizedAttributeValue(element, kAXBoundsForRangeParameterizedAttribute as CFString,
            value, &rectValue) == .success, let rectValue, CFGetTypeID(rectValue) == AXValueGetTypeID() {
            var rect = CGRect.zero
            if AXValueGetValue(rectValue as! AXValue, .cgRect, &rect), !rect.isEmpty,
               rect.maxX.isFinite, rect.maxY.isFinite {
                bounds = rect
            }
        }
    }
    let full = value as NSString
    let validRange = fullValue != nil && value.utf16.count <= 65536 && range.location >= 0 && range.length > 0 && range.location <= full.length &&
        range.length <= full.length - range.location && full.substring(with: NSRange(location: range.location, length: range.length)) == text
    return Selection(element: element, range: range, text: text, pid: pid, bounds: bounds,
                     editable: canSet && settable.boolValue && validRange, value: value)
}

func focusExpected(_ expected: Selection, value: String) -> Bool {
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == expected.pid,
          let current = attribute(expected.element, kAXValueAttribute) as? String, current == value else { return false }
    let system = AXUIElementCreateSystemWide()
    if let focused = attribute(system, kAXFocusedUIElementAttribute), CFEqual(focused, expected.element) { return true }
    guard AXUIElementSetAttributeValue(expected.element, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success,
          let focused = attribute(system, kAXFocusedUIElementAttribute), CFEqual(focused, expected.element) else { return false }
    return true
}

func isExpectedFocus(_ expected: Selection) -> Bool {
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == expected.pid,
          let focused = attribute(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute) else { return false }
    return CFEqual(focused, expected.element)
}

func selectExpected(_ expected: Selection, range: CFRange, value: String, text: String) -> Bool {
    var selection = range
    guard focusExpected(expected, value: value), let rangeValue = AXValueCreate(.cfRange, &selection) else { return false }
    guard AXUIElementSetAttributeValue(expected.element, kAXSelectedTextRangeAttribute as CFString, rangeValue) == .success,
          let current = capture(), current.editable, CFEqual(current.element, expected.element),
          current.range.location == range.location, current.range.length == range.length,
          current.text == text, current.value == value else { return false }
    return true
}

final class ClipboardPaste {
    private let board = NSPasteboard.general
    private var saved: [NSPasteboardItem] = []
    private var temporaryChangeCount: Int?
    private(set) var restorationFailed = false
    var ownsTemporary: Bool { temporaryChangeCount == board.changeCount }

    func prepare(_ text: String) -> Bool {
        let initial = board.changeCount
        for item in board.pasteboardItems ?? [] {
            let copy = NSPasteboardItem()
            for type in item.types {
                guard let data = item.data(forType: type), copy.setData(data, forType: type) else { return false }
            }
            saved.append(copy)
        }
        guard board.changeCount == initial else { return false }
        let temporary = NSPasteboardItem()
        guard temporary.setString(text, forType: .string),
              temporary.setData(Data(), forType: NSPasteboard.PasteboardType(rawValue: "org.nspasteboard.TransientType")) else { return false }
        let cleared = board.clearContents()
        guard board.writeObjects([temporary]) else {
            if board.changeCount == cleared {
                board.clearContents()
                if !saved.isEmpty { restorationFailed = !board.writeObjects(saved) }
            }
            return false
        }
        temporaryChangeCount = board.changeCount
        return true
    }

    func restore() -> Bool {
        guard let count = temporaryChangeCount else { return true }
        if board.changeCount != count { temporaryChangeCount = nil; return true }
        board.clearContents()
        let success = saved.isEmpty || board.writeObjects(saved)
        if success { temporaryChangeCount = nil }
        return success
    }
}

func sendNativeKeys(action: Character, pid: pid_t) -> Bool {
    let flags = CGEventSource.flagsState(.combinedSessionState)
    if !flags.intersection([.maskCommand, .maskControl, .maskAlternate, .maskShift]).isEmpty { return false }
    let key: CGKeyCode = action == "i" ? 9 : 6
    guard let down = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: true),
          let up = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: false) else { return false }
    down.flags = action == "r" ? [.maskCommand, .maskShift] : .maskCommand
    up.flags = down.flags
    down.postToPid(pid)
    up.postToPid(pid)
    return true
}

func run() {
    guard AXIsProcessTrusted() else {
        if CommandLine.arguments.contains("--prompt") {
            _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
        }
        send(["status": "permission"])
        return
    }
    guard var original = capture() else {
        send(["status": "empty"])
        return
    }
    var response: [String: Any] = [
        "status": "selection", "text": original.text, "pid": original.pid, "editable": original.editable, "canReplace": original.editable, "nativeHistory": true, "rebase": true
    ]
    if let bounds = original.bounds {
        response["x"] = bounds.maxX
        response["y"] = bounds.maxY
    }
    send(response)

    guard original.editable else { return }
    var expected = original
    var expectedValue = original.value
    var expectedText = original.text
    var expectedRange = original.range
    var applied = false
    var appliedValue: String?
    var appliedText: String?
    while true {
        var header = ""
        for _ in 0..<7 {
            let byte = getchar()
            if byte == 10 { break }
            guard (byte >= 48 && byte <= 57) || (header.isEmpty && [98, 105, 117, 114, 115].contains(byte)) else { return }
            header.append(Character(UnicodeScalar(UInt8(byte))))
        }
        if header == "b0" {
            if NSWorkspace.shared.frontmostApplication?.processIdentifier != expected.pid { send(["status": "focus"]); continue }
            var selected = capture()
            if selected == nil && selectExpected(expected, range: expectedRange, value: expectedValue, text: expectedText) { selected = capture() }
            guard let selected, selected.editable, selected.pid == expected.pid, CFEqual(selected.element, expected.element) else {
                send(["status": "changed"])
                continue
            }
            original = selected
            expected = selected
            expectedValue = selected.value
            expectedText = selected.text
            expectedRange = selected.range
            applied = false
            appliedValue = nil
            appliedText = nil
            send(["status": "rebased", "text": selected.text])
            continue
        }
        if header == "s0" {
            if let appliedValue, let appliedText, let current = attribute(expected.element, kAXValueAttribute) as? String {
                if current == original.value || current == appliedValue {
                    let isApplied = current == appliedValue
                    expectedValue = current
                    expectedText = isApplied ? appliedText : original.text
                    expectedRange = CFRange(location: original.range.location, length: expectedText.utf16.count)
                    send(["status": "history", "history": isApplied ? "applied" : "undone"])
                } else { send(["status": "history", "history": "changed"]) }
            } else { send(["status": "history", "history": "unknown"]) }
            continue
        }
        var action: Character = applied ? "u" : "i"
        if let first = header.first, ["i", "u", "r"].contains(first) { action = first; header.removeFirst() }
        else if applied && expectedText == original.text { action = "r" }
        guard header.count <= 5, let count = Int(header), count > 0, count <= 64000 else { return }
        var bytes: [UInt8] = []
        bytes.reserveCapacity(count)
        for _ in 0..<count {
            let byte = getchar()
            guard byte > 0 else { return }
            bytes.append(UInt8(byte))
        }
        guard let replacement = String(bytes: bytes, encoding: .utf8) else { return }
        if replacement == expectedText { send(["status": "unchanged"]); continue }
        if NSWorkspace.shared.frontmostApplication?.processIdentifier != expected.pid {
            send(["status": "focus"])
            continue
        }
        let ready = action == "i" ? selectExpected(expected, range: expectedRange, value: expectedValue, text: expectedText) : focusExpected(expected, value: expectedValue)
        guard ready else {
            send(["status": "changed"])
            continue
        }
        let previous = expectedValue as NSString
        let prefix = previous.substring(to: expectedRange.location)
        let suffix = previous.substring(from: expectedRange.location + expectedRange.length)
        let clipboard = ClipboardPaste()
        if action == "i" && !clipboard.prepare(replacement) { send(["status": "clipboard", "clipboardRestored": !clipboard.restorationFailed]); continue }
        if action == "i" && (!clipboard.ownsTemporary || !isExpectedFocus(expected)) {
            let restored = clipboard.restore()
            send(restored ? ["status": "changed"] : ["status": "clipboard", "clipboardRestored": false])
            continue
        }
        guard sendNativeKeys(action: action, pid: expected.pid) else {
            let restored = action != "i" || clipboard.restore()
            send(restored ? ["status": "unavailable"] : ["status": "unverified", "clipboardRestored": false])
            return
        }
        var matched = false
        var actualValue = ""
        var inserted = ""
        for _ in 0..<40 {
            Thread.sleep(forTimeInterval: 0.025)
            guard let current = attribute(expected.element, kAXValueAttribute) as? String else { continue }
            let full = current as NSString
            let prefixLength = (prefix as NSString).length
            let suffixLength = (suffix as NSString).length
            guard full.length >= prefixLength + suffixLength,
                  full.substring(to: prefixLength) == prefix,
                  full.substring(from: full.length - suffixLength) == suffix else { continue }
            let insertedText = full.substring(with: NSRange(location: prefixLength, length: full.length - prefixLength - suffixLength))
            func normalize(_ text: String) -> String { text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n") }
            if normalize(insertedText) == normalize(replacement) {
                actualValue = current; inserted = insertedText; matched = true; break
            }
        }
        let clipboardRestored = action != "i" || clipboard.restore()
        if !matched {
            send(["status": "unverified", "clipboardRestored": clipboardRestored])
            return
        }
        expectedValue = actualValue
        expectedText = inserted
        if action == "i" { appliedValue = actualValue; appliedText = inserted }
        expectedRange = CFRange(location: expectedRange.location, length: inserted.utf16.count)
        applied = true
        _ = selectExpected(expected, range: expectedRange, value: expectedValue, text: expectedText)
        send(["status": "applied", "editable": true, "clipboardRestored": clipboardRestored])
    }
}

run()
