#include <windows.h>
#include <uiautomation.h>
#include <oleacc.h>
#include <ole2.h>
#include <wrl/client.h>
#include <cmath>
#include <cstring>
#include <iostream>
#include <cstdio>
#include <fcntl.h>
#include <io.h>
#include <string>
#include <string_view>
#include <vector>

using Microsoft::WRL::ComPtr;

static std::string utf8(std::wstring_view text) {
  const int length = static_cast<int>(text.size());
  const int size = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, text.data(), length, nullptr, 0, nullptr, nullptr);
  std::string result(size, '\0');
  if (size) WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, text.data(), length, result.data(), size, nullptr, nullptr);
  return result;
}

static std::wstring wide(const std::string& text) {
  const int length = static_cast<int>(text.size());
  const int size = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, text.data(), length, nullptr, 0);
  std::wstring result(size, L'\0');
  if (size) MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, text.data(), length, result.data(), size);
  return result;
}

static void jsonText(const std::string& text) {
  constexpr char digits[] = "0123456789abcdef";
  std::cout << '"';
  for (unsigned char c : text) {
    if (c < 32) std::cout << "\\u00" << digits[c >> 4] << digits[c & 15];
    else {
      if (c == '"' || c == '\\') std::cout << '\\';
      std::cout << c;
    }
  }
  std::cout << '"';
}

struct Selection {
  ComPtr<IUIAutomationElement> element;
  ComPtr<IUIAutomationTextRange> range;
  std::wstring text;
  HWND window = nullptr;
  HWND edit = nullptr;
  bool valueReplace = false;
  std::wstring value;
  std::wstring prefix;
  bool editable = false;
  DWORD pid = 0;
  DWORD start = 0;
  DWORD end = 0;
  double x = 0;
  double y = 0;
};

static bool getEditRange(HWND control, DWORD& start, DWORD& end) {
  DWORD_PTR result;
  return SendMessageTimeoutW(control, EM_GETSEL, reinterpret_cast<WPARAM>(&start),
      reinterpret_cast<LPARAM>(&end), SMTO_ABORTIFHUNG | SMTO_BLOCK, 250, &result) && start < end;
}

static void captureEdit(Selection& selection, HWND focused) {
  UIA_HWND nativeHandle = nullptr;
  selection.element->get_CurrentNativeWindowHandle(&nativeHandle);
  const HWND control = static_cast<HWND>(nativeHandle);
  if (!control || control != focused) return;

  DWORD pid = 0;
  wchar_t name[128]{};
  GetWindowThreadProcessId(control, &pid);
  if (pid != selection.pid || !GetClassNameW(control, name, 128) ||
      (_wcsicmp(name, L"Edit") != 0 && _wcsnicmp(name, L"WindowsForms10.EDIT.", 20) != 0)) return;
  const auto style = GetWindowLongPtrW(control, GWL_STYLE);
  constexpr UINT flags = SMTO_ABORTIFHUNG | SMTO_BLOCK;
  DWORD_PTR passwordChar = 0;
  if ((style & ES_PASSWORD) || !SendMessageTimeoutW(control, EM_GETPASSWORDCHAR, 0, 0, flags, 250, &passwordChar) ||
      passwordChar || !getEditRange(control, selection.start, selection.end)) return;

  DWORD_PTR length = 0;
  if (!SendMessageTimeoutW(control, WM_GETTEXTLENGTH, 0, 0, flags, 250, &length) ||
      length > 65536 || length < selection.end) return;
  std::wstring content(length + 1, L'\0');
  DWORD_PTR copied = 0;
  if (!SendMessageTimeoutW(control, WM_GETTEXT, content.size(),
      reinterpret_cast<LPARAM>(content.data()), flags, 250, &copied) || copied < selection.end) return;
  content.resize(copied);
  const auto selected = content.substr(selection.start, selection.end - selection.start);
  if (selection.text.empty()) selection.text = selected;
  if (selection.text == selected && !(style & ES_READONLY) && IsWindowEnabled(control)) {
    selection.edit = control;
    selection.value = content;
    selection.prefix = content.substr(0, selection.start);
  }
  SecureZeroMemory(content.data(), content.size() * sizeof(wchar_t));
}

static void readSelection(Selection& selection) {
  ComPtr<IUIAutomationTextPattern> pattern;
  ComPtr<IUIAutomationTextRangeArray> ranges;
  int count = 0;
  if (SUCCEEDED(selection.element->GetCurrentPatternAs(UIA_TextPatternId, IID_PPV_ARGS(&pattern))) && pattern &&
      SUCCEEDED(pattern->GetSelection(&ranges)) && ranges && SUCCEEDED(ranges->get_Length(&count)) &&
      count == 1 && SUCCEEDED(ranges->GetElement(0, &selection.range)) && selection.range) {
    BSTR text = nullptr;
    const HRESULT textResult = selection.range->GetText(8001, &text);
    if (SUCCEEDED(textResult) && text && SysStringLen(text) <= 8000) {
      selection.text.assign(text, SysStringLen(text));
    }
    SysFreeString(text);
  }
}

static void captureValue(Selection& selection) {
  if (!selection.element || !selection.range || selection.text.empty() || selection.edit) return;
  ComPtr<IUIAutomationValuePattern> valuePattern;
  ComPtr<IUIAutomationTextPattern> textPattern;
  ComPtr<IUIAutomationTextRange> document;
  BOOL readOnly = TRUE;
  BSTR value = nullptr;
  BSTR prefix = nullptr;
  if (SUCCEEDED(selection.element->GetCurrentPatternAs(UIA_ValuePatternId, IID_PPV_ARGS(&valuePattern))) && valuePattern &&
      SUCCEEDED(valuePattern->get_CurrentIsReadOnly(&readOnly)) && !readOnly &&
      SUCCEEDED(valuePattern->get_CurrentValue(&value)) && value && SysStringLen(value) <= 65536 &&
      SUCCEEDED(selection.element->GetCurrentPatternAs(UIA_TextPatternId, IID_PPV_ARGS(&textPattern))) && textPattern &&
      SUCCEEDED(textPattern->get_DocumentRange(&document)) && document &&
      SUCCEEDED(document->MoveEndpointByRange(TextPatternRangeEndpoint_End, selection.range.Get(), TextPatternRangeEndpoint_Start)) &&
      SUCCEEDED(document->GetText(-1, &prefix)) && prefix) {
    selection.value.assign(value, SysStringLen(value));
    selection.prefix.assign(prefix, SysStringLen(prefix));
    const auto offset = selection.prefix.size();
    selection.valueReplace = offset + selection.text.size() <= selection.value.size() &&
        selection.value.compare(0, offset, selection.prefix) == 0 &&
        selection.value.compare(offset, selection.text.size(), selection.text) == 0;
  }
  SysFreeString(value);
  SysFreeString(prefix);
}

static bool readValue(const Selection& expected, const std::wstring& value) {
  if (GetForegroundWindow() != expected.window) return false;
  int pid = 0;
  BOOL password = TRUE, readOnly = TRUE;
  BSTR actual = nullptr;
  ComPtr<IUIAutomationValuePattern> pattern;
  const bool matches = expected.element &&
      SUCCEEDED(expected.element->get_CurrentProcessId(&pid)) && static_cast<DWORD>(pid) == expected.pid &&
      SUCCEEDED(expected.element->get_CurrentIsPassword(&password)) && !password &&
      SUCCEEDED(expected.element->GetCurrentPatternAs(UIA_ValuePatternId, IID_PPV_ARGS(&pattern))) && pattern &&
      SUCCEEDED(pattern->get_CurrentIsReadOnly(&readOnly)) && !readOnly &&
      SUCCEEDED(pattern->get_CurrentValue(&actual)) && actual &&
      std::wstring_view(actual, SysStringLen(actual)) == value;
  SysFreeString(actual);
  return matches;
}

static bool readCurrentValue(const Selection& expected, std::wstring& value) {
  if (!expected.element) return false;
  int pid = 0;
  BOOL password = TRUE;
  if (FAILED(expected.element->get_CurrentProcessId(&pid)) || static_cast<DWORD>(pid) != expected.pid ||
      FAILED(expected.element->get_CurrentIsPassword(&password)) || password) return false;
  if (expected.edit) {
    DWORD_PTR length = 0, copied = 0;
    constexpr UINT flags = SMTO_ABORTIFHUNG | SMTO_BLOCK;
    if (!IsWindow(expected.edit) || !SendMessageTimeoutW(expected.edit, WM_GETTEXTLENGTH, 0, 0, flags, 250, &length) || length > 65536) return false;
    std::wstring content(length + 1, L'\0');
    if (!SendMessageTimeoutW(expected.edit, WM_GETTEXT, content.size(), reinterpret_cast<LPARAM>(content.data()), flags, 250, &copied)) return false;
    content.resize(copied);
    value = content;
    SecureZeroMemory(content.data(), content.size() * sizeof(wchar_t));
    return true;
  }
  ComPtr<IUIAutomationValuePattern> pattern;
  BSTR actual = nullptr;
  const bool success = SUCCEEDED(expected.element->GetCurrentPatternAs(UIA_ValuePatternId, IID_PPV_ARGS(&pattern))) && pattern &&
      SUCCEEDED(pattern->get_CurrentValue(&actual)) && actual && SysStringLen(actual) <= 65536;
  if (success) value.assign(actual, SysStringLen(actual));
  SysFreeString(actual);
  return success;
}

static std::wstring normalizedLines(std::wstring_view text) {
  std::wstring result;
  result.reserve(text.size());
  for (size_t i = 0; i < text.size(); ++i) {
    if (text[i] == L'\r') {
      result.push_back(L'\n');
      if (i + 1 < text.size() && text[i + 1] == L'\n') ++i;
    } else result.push_back(text[i]);
  }
  return result;
}

static bool matchesReplacement(const Selection& expected, const std::wstring& replacement,
                               const std::wstring& actual, std::wstring& inserted) {
  const auto suffix = expected.value.substr(expected.prefix.size() + expected.text.size());
  if (actual.size() < expected.prefix.size() + suffix.size() ||
      actual.compare(0, expected.prefix.size(), expected.prefix) != 0 ||
      actual.compare(actual.size() - suffix.size(), suffix.size(), suffix) != 0) return false;
  inserted = actual.substr(expected.prefix.size(), actual.size() - expected.prefix.size() - suffix.size());
  return normalizedLines(inserted) == normalizedLines(replacement);
}

static Selection capture(IUIAutomation* automation, bool allowPointer = false);

static bool isExpectedFocus(IUIAutomation* automation, const Selection& expected) {
  if (GetForegroundWindow() != expected.window) return false;
  ComPtr<IUIAutomationElement> focused;
  BOOL same = FALSE;
  return SUCCEEDED(automation->GetFocusedElement(&focused)) && focused &&
      SUCCEEDED(automation->CompareElements(expected.element.Get(), focused.Get(), &same)) && same;
}

static bool focusExpected(IUIAutomation* automation, const Selection& expected) {
  if (!readValue(expected, expected.value) || FAILED(expected.element->SetFocus())) return false;
  return isExpectedFocus(automation, expected) && readValue(expected, expected.value);
}

static bool selectExpected(IUIAutomation* automation, const Selection& expected) {
  if (!focusExpected(automation, expected)) return false;
  ComPtr<IUIAutomationTextPattern> pattern;
  ComPtr<IUIAutomationTextRange> range;
  int moved = 0;
  if (FAILED(expected.element->GetCurrentPatternAs(UIA_TextPatternId, IID_PPV_ARGS(&pattern))) || !pattern ||
      FAILED(pattern->get_DocumentRange(&range)) || !range ||
      FAILED(range->MoveEndpointByUnit(TextPatternRangeEndpoint_Start, TextUnit_Character, static_cast<int>(expected.prefix.size()), &moved)) ||
      FAILED(range->MoveEndpointByRange(TextPatternRangeEndpoint_End, range.Get(), TextPatternRangeEndpoint_Start)) ||
      FAILED(range->MoveEndpointByUnit(TextPatternRangeEndpoint_End, TextUnit_Character, static_cast<int>(expected.text.size()), &moved))) return false;
  BSTR selected = nullptr;
  const bool sameText = SUCCEEDED(range->GetText(-1, &selected)) && selected &&
      std::wstring_view(selected, SysStringLen(selected)) == expected.text;
  SysFreeString(selected);
  if (!sameText || FAILED(range->Select())) return false;
  const auto verified = capture(automation);
  BOOL same = FALSE;
  return verified.valueReplace && verified.value == expected.value && verified.prefix == expected.prefix &&
      verified.text == expected.text && verified.element &&
      SUCCEEDED(automation->CompareElements(expected.element.Get(), verified.element.Get(), &same)) && same;
}

struct ClipboardItem { UINT format; HANDLE data; };

static void freeClipboardItem(ClipboardItem& item) {
  if (!item.data) return;
  if (item.format == CF_BITMAP || item.format == CF_PALETTE) DeleteObject(item.data);
  else if (item.format == CF_ENHMETAFILE) DeleteEnhMetaFile(static_cast<HENHMETAFILE>(item.data));
  else if (item.format == CF_METAFILEPICT) {
    auto* metafile = static_cast<METAFILEPICT*>(GlobalLock(item.data));
    if (metafile) { if (metafile->hMF) DeleteMetaFile(metafile->hMF); GlobalUnlock(item.data); }
    GlobalFree(item.data);
  } else GlobalFree(item.data);
  item.data = nullptr;
}

struct ClipboardPaste {
  HWND owner = nullptr;
  bool active = false;
  bool restorationFailed = false;
  std::vector<ClipboardItem> original;
  ~ClipboardPaste() {
    for (auto& item : original) freeClipboardItem(item);
    if (owner) DestroyWindow(owner);
  }
  bool open() const {
    for (int attempt = 0; attempt < 80; ++attempt) {
      if (OpenClipboard(owner)) return true;
      Sleep(25);
    }
    return false;
  }
  bool restoreOpen() {
    if (!EmptyClipboard()) return false;
    bool success = true;
    for (auto& item : original) {
      if (SetClipboardData(item.format, item.data)) item.data = nullptr;
      else success = false;
    }
    return success;
  }
  bool prepare(const std::wstring& text) {
    owner = CreateWindowExW(0, L"STATIC", L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, GetModuleHandleW(nullptr), nullptr);
    if (!owner || !open()) return false;
    bool safe = true;
    UINT format = 0;
    SetLastError(ERROR_SUCCESS);
    while ((format = EnumClipboardFormats(format)) != 0) {
      if (format == CF_OWNERDISPLAY || format == CF_DSPBITMAP || format == CF_DSPMETAFILEPICT ||
          format == CF_DSPENHMETAFILE || (format >= CF_PRIVATEFIRST && format <= CF_PRIVATELAST) ||
          (format >= CF_GDIOBJFIRST && format <= CF_GDIOBJLAST)) { safe = false; break; }
      HANDLE data = GetClipboardData(format);
      if (!data) { safe = false; break; }
      HANDLE copy = format == CF_ENHMETAFILE
          ? CopyEnhMetaFileW(static_cast<HENHMETAFILE>(data), nullptr)
          : OleDuplicateData(data, static_cast<CLIPFORMAT>(format), GMEM_MOVEABLE);
      if (!copy) { safe = false; break; }
      original.push_back({format, copy});
      SetLastError(ERROR_SUCCESS);
    }
    if (GetLastError() != ERROR_SUCCESS) safe = false;
    HGLOBAL replacement = nullptr, excluded = nullptr;
    const UINT excludeFormat = RegisterClipboardFormatW(L"ExcludeClipboardContentFromMonitorProcessing");
    if (safe && excludeFormat) {
      replacement = GlobalAlloc(GMEM_MOVEABLE, (text.size() + 1) * sizeof(wchar_t));
      excluded = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, sizeof(DWORD));
      auto* buffer = replacement ? static_cast<wchar_t*>(GlobalLock(replacement)) : nullptr;
      if (buffer) {
        std::memcpy(buffer, text.c_str(), (text.size() + 1) * sizeof(wchar_t));
        GlobalUnlock(replacement);
      } else safe = false;
      if (!excluded) safe = false;
    } else safe = false;
    if (safe && EmptyClipboard()) {
      if (SetClipboardData(CF_UNICODETEXT, replacement)) replacement = nullptr; else safe = false;
      if (safe && SetClipboardData(excludeFormat, excluded)) excluded = nullptr; else safe = false;
      if (safe) active = true;
      else restorationFailed = !restoreOpen();
    } else safe = false;
    if (replacement) GlobalFree(replacement);
    if (excluded) GlobalFree(excluded);
    CloseClipboard();
    return safe;
  }
  bool restore() {
    if (!active || !open()) return false;
    const bool unchanged = GetClipboardOwner() == owner;
    const bool restored = !unchanged || restoreOpen();
    if (restored) active = false;
    CloseClipboard();
    return restored;
  }
};

static bool sendKeys(char action, bool* partial = nullptr) {
  if (partial) *partial = false;
  if ((GetAsyncKeyState(VK_CONTROL) & 0x8000) || (GetAsyncKeyState(VK_MENU) & 0x8000) ||
      (GetAsyncKeyState(VK_SHIFT) & 0x8000) || (GetAsyncKeyState(VK_LWIN) & 0x8000) ||
      (GetAsyncKeyState(VK_RWIN) & 0x8000)) return false;
  std::vector<INPUT> inputs;
  INPUT ctrl{}; ctrl.type = INPUT_KEYBOARD; ctrl.ki.wVk = VK_CONTROL;
  INPUT key{}; key.type = INPUT_KEYBOARD; key.ki.wVk = action == 'i' ? 'V' : action == 'u' ? 'Z' : 'Y';
  INPUT keyUp = key; keyUp.ki.dwFlags = KEYEVENTF_KEYUP;
  INPUT ctrlUp = ctrl; ctrlUp.ki.dwFlags = KEYEVENTF_KEYUP;
  inputs = {ctrl, key, keyUp, ctrlUp};
  if (inputs.empty()) return false;
  const UINT sent = SendInput(static_cast<UINT>(inputs.size()), inputs.data(), sizeof(INPUT));
  if (sent == inputs.size()) return true;
  if (partial) *partial = sent > 0;
  if (sent > 0) {
    INPUT release{}; release.type = INPUT_KEYBOARD; release.ki.wVk = VK_CONTROL; release.ki.dwFlags = KEYEVENTF_KEYUP;
    SendInput(1, &release, sizeof(INPUT));
  }
  return false;
}

static bool focusExpectedEdit(const Selection& expected) {
  if (!expected.edit || GetForegroundWindow() != expected.window || !IsWindow(expected.edit)) return false;
  DWORD pid = 0;
  GetWindowThreadProcessId(expected.edit, &pid);
  if (pid != expected.pid) return false;
  constexpr UINT flags = SMTO_ABORTIFHUNG | SMTO_BLOCK;
  DWORD_PTR length = 0, copied = 0, result = 0;
  if (!SendMessageTimeoutW(expected.edit, WM_GETTEXTLENGTH, 0, 0, flags, 250, &length) ||
      length != expected.value.size() || length > 65536) return false;
  std::wstring content(length + 1, L'\0');
  if (!SendMessageTimeoutW(expected.edit, WM_GETTEXT, content.size(), reinterpret_cast<LPARAM>(content.data()), flags, 250, &copied) ||
      copied != expected.value.size()) return false;
  content.resize(copied);
  const bool matches = content == expected.value;
  SecureZeroMemory(content.data(), content.size() * sizeof(wchar_t));
  return matches && SUCCEEDED(expected.element->SetFocus()) &&
      SendMessageTimeoutW(expected.edit, EM_SETSEL, expected.start, expected.end, flags, 250, &result);
}

static Selection capture(IUIAutomation* automation, bool allowPointer) {
  Selection selection;
  selection.window = GetForegroundWindow();
  if (!selection.window) return {};
  DWORD foregroundPid = 0;
  GetWindowThreadProcessId(selection.window, &foregroundPid);
  if (!foregroundPid) return {};
  selection.pid = foregroundPid;
  if (SUCCEEDED(automation->GetFocusedElement(&selection.element)) && selection.element) {
    BOOL password = TRUE;
    int pid = 0;
    if (FAILED(selection.element->get_CurrentIsPassword(&password)) || password) return {};
    if (FAILED(selection.element->get_CurrentProcessId(&pid)) ||
        static_cast<DWORD>(pid) != foregroundPid) selection.element.Reset();
  }

  POINT pointer{};
  GetCursorPos(&pointer);
  if (selection.element) readSelection(selection);
  selection.x = pointer.x;
  selection.y = pointer.y;
  GUITHREADINFO gui{sizeof(gui)};
  if (GetGUIThreadInfo(0, &gui)) {
    if (selection.element) captureEdit(selection, gui.hwndFocus);
    POINT caret{gui.rcCaret.right, gui.rcCaret.bottom};
    if (gui.hwndCaret && ClientToScreen(gui.hwndCaret, &caret)) {
      selection.x = caret.x;
      selection.y = caret.y;
    }
  }
  if (selection.text.empty() && allowPointer &&
      GetAncestor(WindowFromPoint(pointer), GA_ROOT) == selection.window) {
    ComPtr<IUIAutomationElement> element;
    ComPtr<IUIAutomationTreeWalker> walker;
    if (SUCCEEDED(automation->ElementFromPoint(pointer, &element)) &&
        SUCCEEDED(automation->get_RawViewWalker(&walker)) && walker) {
      for (int depth = 0; element && depth < 8; ++depth) {
        BOOL password = TRUE;
        int pid = 0;
        if (FAILED(element->get_CurrentIsPassword(&password)) || password ||
            FAILED(element->get_CurrentProcessId(&pid)) ||
            pid != static_cast<int>(selection.pid)) break;
        selection.element = element;
        selection.range.Reset();
        readSelection(selection);
        if (!selection.text.empty()) {
          selection.edit = nullptr;
          break;
        }
        ComPtr<IUIAutomationElement> parent;
        if (FAILED(walker->GetParentElement(element.Get(), &parent))) break;
        element = parent;
      }
    }
  }
  if (selection.element) {
    VARIANT readOnly;
    VariantInit(&readOnly);
    if (selection.range && SUCCEEDED(selection.range->GetAttributeValue(UIA_IsReadOnlyAttributeId, &readOnly)) &&
        readOnly.vt == VT_BOOL) selection.editable = readOnly.boolVal == VARIANT_FALSE;
    VariantClear(&readOnly);
    if (selection.edit) selection.editable = true;
    captureValue(selection);
    if (selection.valueReplace) selection.editable = true;
  }
  if (selection.text.empty() || selection.text.find(L'\0') != std::wstring::npos || GetForegroundWindow() != selection.window) return {};

  SAFEARRAY* bounds = nullptr;
  if (selection.range && SUCCEEDED(selection.range->GetBoundingRectangles(&bounds)) && bounds) {
    LONG lower = 0;
    LONG upper = -1;
    if (SUCCEEDED(SafeArrayGetLBound(bounds, 1, &lower)) &&
        SUCCEEDED(SafeArrayGetUBound(bounds, 1, &upper))) {
      for (LONG index = upper - 3; index >= lower; index -= 4) {
        double rect[4]{};
        bool valid = true;
        for (LONG offset = 0; offset < 4; ++offset) {
          LONG position = index + offset;
          valid = valid && SUCCEEDED(SafeArrayGetElement(bounds, &position, &rect[offset])) &&
              std::isfinite(rect[offset]);
        }
        if (valid && rect[2] > 0 && rect[3] > 0) {
          selection.x = rect[0] + rect[2];
          selection.y = rect[1] + rect[3];
          break;
        }
      }
    }
  }
  if (bounds) SafeArrayDestroy(bounds);

  return selection;
}

static void run(bool allowPointer) {
  ComPtr<IUIAutomation> automation;
  if (FAILED(CoCreateInstance(CLSID_CUIAutomation, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&automation)))) {
    std::cout << "{\"status\":\"unavailable\"}" << std::endl;
    return;
  }
  auto original = capture(automation.Get(), allowPointer);
  const auto foreground = GetForegroundWindow();
  wchar_t className[80]{};
  if (original.text.empty() && foreground && GetClassNameW(foreground, className, 80) &&
      std::wstring_view(className).find(L"Chrome_WidgetWin_") == 0) {
    POINT cursor{};
    GetCursorPos(&cursor);
    HWND target = WindowFromPoint(cursor);
    if (!target || GetAncestor(target, GA_ROOT) != foreground) target = foreground;
    ComPtr<IAccessible> accessible;
    AccessibleObjectFromWindow(target, OBJID_CLIENT, IID_PPV_ARGS(&accessible));
    for (int attempt = 0; attempt < 5 && GetForegroundWindow() == foreground; ++attempt) {
      Sleep(65);
      original = capture(automation.Get(), allowPointer);
      if (!original.text.empty()) break;
    }
  }
  const std::string text = utf8(original.text);
  if (text.empty()) {
    std::cout << "{\"status\":\"empty\"}" << std::endl;
    return;
  }
  std::cout << "{\"status\":\"selection\",\"text\":";
  jsonText(text);
  std::cout << ",\"pid\":" << original.pid << ",\"x\":" << original.x << ",\"y\":" << original.y
            << ",\"editable\":" << (original.editable ? "true" : "false")
            << ",\"canReplace\":" << (original.edit || original.valueReplace ? "true" : "false")
            << ",\"nativeHistory\":true,\"rebase\":true}" << std::endl;
  if (!original.edit && !original.valueReplace) return;
  _setmode(_fileno(stdin), _O_BINARY);
  auto expected = original;
  bool valueApplied = false;
  std::wstring appliedValue, appliedText;
  std::string header;
  while (std::getline(std::cin, header)) {
    if (header == "b0") {
      if (GetForegroundWindow() != expected.window) {
        std::cout << "{\"status\":\"focus\"}" << std::endl;
        continue;
      }
      auto selected = capture(automation.Get());
      if (!selected.element) {
        const bool restored = expected.valueReplace ? selectExpected(automation.Get(), expected) : focusExpectedEdit(expected);
        if (restored) selected = capture(automation.Get());
      }
      BOOL same = FALSE;
      if (!selected.element || selected.window != expected.window || selected.pid != expected.pid ||
          (!selected.edit && !selected.valueReplace) ||
          FAILED(automation->CompareElements(expected.element.Get(), selected.element.Get(), &same)) || !same) {
        std::cout << "{\"status\":\"changed\"}" << std::endl;
        continue;
      }
      original = selected;
      expected = selected;
      valueApplied = false;
      appliedValue.clear();
      appliedText.clear();
      std::cout << "{\"status\":\"rebased\",\"text\":";
      jsonText(utf8(selected.text));
      std::cout << "}" << std::endl;
      continue;
    }
    if (header == "s0") {
      std::wstring actual;
      if (appliedValue.empty() || !readCurrentValue(expected, actual)) {
        std::cout << "{\"status\":\"history\",\"history\":\"unknown\"}" << std::endl;
      } else if (actual == original.value || actual == appliedValue) {
        const bool applied = actual == appliedValue;
        expected.value = actual;
        expected.text = applied ? appliedText : original.text;
        if (expected.edit) expected.end = expected.start + static_cast<DWORD>(expected.text.size());
        std::cout << "{\"status\":\"history\",\"history\":\"" << (applied ? "applied" : "undone") << "\"}" << std::endl;
      } else {
        std::cout << "{\"status\":\"history\",\"history\":\"changed\"}" << std::endl;
      }
      continue;
    }
    char action = valueApplied ? 'u' : 'i';
    if (!header.empty() && (header[0] == 'i' || header[0] == 'u' || header[0] == 'r')) {
      action = header[0];
      header.erase(0, 1);
    } else if (valueApplied && expected.text == original.text) {
      action = 'r';
    }
    if (header.empty() || header.size() > 5 || header.find_first_not_of("0123456789") != std::string::npos) break;
    const auto length = std::stoul(header);
    if (!length || length > 64000) break;
    std::string input(length, '\0');
    if (!std::cin.read(input.data(), length) || input.find('\0') != std::string::npos) break;
    auto replacement = wide(input);
    if (replacement == expected.text) {
      std::cout << "{\"status\":\"unchanged\"}" << std::endl;
      continue;
    }
    if (expected.valueReplace) {
      if (GetForegroundWindow() != expected.window) {
        std::cout << "{\"status\":\"focus\"}" << std::endl;
        continue;
      }
      if (replacement.empty() || !(action == 'i' ? selectExpected(automation.Get(), expected) : focusExpected(automation.Get(), expected))) {
        std::cout << "{\"status\":\"changed\"}" << std::endl;
        continue;
      }
      ClipboardPaste clipboard;
      if (action == 'i' && !clipboard.prepare(replacement)) {
        std::cout << "{\"status\":\"clipboard\",\"clipboardRestored\":" << (clipboard.restorationFailed ? "false" : "true") << "}" << std::endl;
        continue;
      }
      if (action == 'i' && (GetClipboardOwner() != clipboard.owner || !isExpectedFocus(automation.Get(), expected))) {
        const bool restored = clipboard.restore();
        std::cout << (restored ? "{\"status\":\"changed\"}" : "{\"status\":\"clipboard\",\"clipboardRestored\":false}") << std::endl;
        continue;
      }
      bool partial = false;
      if (!sendKeys(action, &partial)) {
        const bool restored = action != 'i' || clipboard.restore();
        if (!restored) std::cout << "{\"status\":\"unverified\",\"clipboardRestored\":false}" << std::endl;
        else std::cout << (partial ? "{\"status\":\"unverified\"}" : "{\"status\":\"unavailable\"}") << std::endl;
        break;
      }
      bool updated = false;
      std::wstring actualValue, inserted;
      for (int attempt = 0; attempt < 20; ++attempt) {
        Sleep(25);
        if (isExpectedFocus(automation.Get(), expected) && readCurrentValue(expected, actualValue) &&
            matchesReplacement(expected, replacement, actualValue, inserted)) { updated = true; break; }
      }
      const bool clipboardRestored = action != 'i' || clipboard.restore();
      if (!updated) {
        std::cout << "{\"status\":\"unverified\",\"clipboardRestored\":" << (clipboardRestored ? "true" : "false") << "}" << std::endl;
        break;
      }
      expected.value = actualValue;
      expected.text = inserted;
      if (action == 'i') { appliedValue = actualValue; appliedText = inserted; }
      valueApplied = true;
      // Some providers cannot reselect even though undo remains available.
      selectExpected(automation.Get(), expected);
      std::cout << "{\"status\":\"applied\",\"editable\":true,\"clipboardRestored\":" << (clipboardRestored ? "true" : "false") << "}" << std::endl;
      continue;
    }
    if (GetForegroundWindow() != expected.window) {
      std::cout << "{\"status\":\"focus\"}" << std::endl;
      continue;
    }
    if (!focusExpectedEdit(expected)) {
      std::cout << "{\"status\":\"changed\"}" << std::endl;
      continue;
    }
    const auto current = capture(automation.Get());
    BOOL sameElement = FALSE;
    if (replacement.empty() ||
        current.window != expected.window || current.pid != expected.pid ||
        current.edit != expected.edit || current.valueReplace != expected.valueReplace || current.start != expected.start || current.end != expected.end ||
        current.value != expected.value || current.prefix != expected.prefix ||
        current.text != expected.text || !current.element ||
        FAILED(automation->CompareElements(expected.element.Get(), current.element.Get(), &sameElement)) ||
        !sameElement || GetForegroundWindow() != expected.window) {
      std::cout << "{\"status\":\"changed\"}" << std::endl;
      break;
    }

    constexpr UINT flags = SMTO_ABORTIFHUNG | SMTO_BLOCK;
    DWORD_PTR result = 0;
    if (action == 'u' || action == 'r') {
      const auto nextValue = current.prefix + replacement + current.value.substr(current.prefix.size() + current.text.size());
      if (!SendMessageTimeoutW(current.edit, EM_UNDO, 0, 0, flags, 500, &result) || !result ||
          !SendMessageTimeoutW(current.edit, EM_SETSEL, current.start, current.start + replacement.size(), flags, 250, &result)) {
        std::cout << "{\"status\":\"unavailable\"}" << std::endl;
        break;
      }
      const auto updated = capture(automation.Get());
      if (updated.edit == current.edit && updated.value == nextValue && updated.text == replacement) {
        expected = updated;
        std::cout << "{\"status\":\"applied\",\"editable\":true}" << std::endl;
        continue;
      }
      std::cout << "{\"status\":\"applied\",\"editable\":false}" << std::endl;
      break;
    }
    if (!SendMessageTimeoutW(current.edit, EM_REPLACESEL, TRUE,
        reinterpret_cast<LPARAM>(replacement.c_str()), flags, 500, &result)) {
      std::cout << "{\"status\":\"unavailable\"}" << std::endl;
      break;
    }
    DWORD start = 0;
    DWORD end = 0;
    const bool canReselect = GetForegroundWindow() == expected.window &&
        SendMessageTimeoutW(current.edit, EM_GETSEL, reinterpret_cast<WPARAM>(&start),
            reinterpret_cast<LPARAM>(&end), flags, 250, &result) &&
        start == end && end == current.start + replacement.size() &&
        SendMessageTimeoutW(current.edit, EM_SETSEL, current.start, end, flags, 250, &result);
    if (canReselect) {
      const auto updated = capture(automation.Get());
      if (updated.window == current.window && updated.edit == current.edit &&
          updated.start == current.start && updated.end == end && updated.text == replacement) {
        expected = updated;
        if (action == 'i') { appliedValue = updated.value; appliedText = replacement; }
        std::cout << "{\"status\":\"applied\",\"editable\":true}" << std::endl;
        continue;
      }
    }
    std::cout << "{\"status\":\"applied\",\"editable\":false}" << std::endl;
    break;
  }
}

static POINT mouseDown;
static bool dragging = false;
static DWORD previousClick = 0;
static POINT previousPoint{};

static LRESULT CALLBACK mouseEvent(int code, WPARAM event, LPARAM data) {
  if (code == HC_ACTION) {
    const auto& mouse = *reinterpret_cast<const MSLLHOOKSTRUCT*>(data);
    if (!(mouse.flags & LLMHF_INJECTED)) {
      if (event == WM_LBUTTONDOWN) {
        mouseDown = mouse.pt;
        dragging = true;
      } else if (event == WM_LBUTTONUP && dragging) {
        dragging = false;
        const bool doubleClick = previousClick && mouse.time - previousClick <= GetDoubleClickTime() &&
            std::abs(previousPoint.x - mouse.pt.x) <= GetSystemMetrics(SM_CXDOUBLECLK) &&
            std::abs(previousPoint.y - mouse.pt.y) <= GetSystemMetrics(SM_CYDOUBLECLK);
        previousClick = mouse.time;
        previousPoint = mouse.pt;
        if (doubleClick || std::abs(mouseDown.x - mouse.pt.x) >= GetSystemMetrics(SM_CXDRAG) ||
            std::abs(mouseDown.y - mouse.pt.y) >= GetSystemMetrics(SM_CYDRAG)) {
          PostThreadMessageW(GetCurrentThreadId(), WM_APP, 0, 0);
        }
      }
    }
  }
  return CallNextHookEx(nullptr, code, event, data);
}

static void CALLBACK selectionEvent(HWINEVENTHOOK, DWORD, HWND window, LONG, LONG, DWORD, DWORD) {
  if (window && GetAncestor(window, GA_ROOT) == GetForegroundWindow()) {
    PostThreadMessageW(GetCurrentThreadId(), WM_APP, 0, 0);
  }
}

static void watch() {
  MSG message{};
  PeekMessageW(&message, nullptr, 0, 0, PM_NOREMOVE);
  const auto mouse = SetWindowsHookExW(WH_MOUSE_LL, mouseEvent, GetModuleHandleW(nullptr), 0);
  const auto selection = SetWinEventHook(EVENT_OBJECT_TEXTSELECTIONCHANGED,
      EVENT_OBJECT_TEXTSELECTIONCHANGED, nullptr, selectionEvent, 0, 0, WINEVENT_OUTOFCONTEXT);
  const auto timer = SetTimer(nullptr, 0, 40, nullptr);
  bool buttonDown = (GetAsyncKeyState(VK_LBUTTON) & 0x8000) != 0;
  POINT start{};
  if (buttonDown) GetCursorPos(&start);
  if (!mouse && !selection && !timer) {
    std::cout << "unavailable" << std::endl;
    return;
  }
  while (GetMessageW(&message, nullptr, 0, 0) > 0) {
    if (message.message == WM_APP) std::cout << "selection" << std::endl;
    if (message.message == WM_TIMER && message.wParam == timer) {
      const bool down = (GetAsyncKeyState(VK_LBUTTON) & 0x8000) != 0;
      if (down && !buttonDown) GetCursorPos(&start);
      if (!down && buttonDown) {
        POINT end{};
        GetCursorPos(&end);
        if (std::abs(start.x - end.x) >= GetSystemMetrics(SM_CXDRAG) ||
            std::abs(start.y - end.y) >= GetSystemMetrics(SM_CYDRAG)) {
          std::cout << "selection" << std::endl;
        }
      }
      buttonDown = down;
    }
    DispatchMessageW(&message);
  }
  if (timer) KillTimer(nullptr, timer);
  if (mouse) UnhookWindowsHookEx(mouse);
  if (selection) UnhookWinEvent(selection);
}

int main(int argc, char** argv) {
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  if (argc > 1 && std::strcmp(argv[1], "--watch") == 0) {
    watch();
    return 0;
  }
  if (FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED))) return 1;
  run(argc > 1 && (std::strcmp(argv[1], "--mouse") == 0 ||
                  std::strcmp(argv[1], "--prompt") == 0));
  CoUninitialize();
}
