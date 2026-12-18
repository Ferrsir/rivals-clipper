// Manual-clip hotkey check shared by the Settings form. src/main/settings.ts has the same rules
// (test/settings-autosave.test.ts keeps them in step). Returns an error sentence, or '' when usable.
(function (root) {
  var MODS = /^(ctrl|control|commandorcontrol|cmdorctrl|command|cmd|alt|option|altgr|shift|super|meta)$/i;
  var KEYS = /^([a-z0-9]|f([1-9]|1[0-9]|2[0-4])|space|tab|backspace|delete|insert|enter|return|escape|esc|up|down|left|right|home|end|pageup|pagedown|plus|num[0-9]|numadd|numsub|nummult|numdiv|numdec|[`~!@#$%^&*()\-_=\[\]{};:'",.<>\/?\\|])$/i;
  function validateHotkey(value) {
    var text = String(value == null ? '' : value).trim();
    if (!text) return '';
    var parts = text.split('+').map(function (p) { return p.trim(); });
    if (text.endsWith('++')) parts = text.slice(0, -2).split('+').map(function (p) { return p.trim(); }).concat('Plus');
    if (parts.some(function (p) { return !p; })) return 'Use a key such as F9, or a combination such as Ctrl+Shift+K.';
    var mods = parts.filter(function (p) { return MODS.test(p); });
    var keys = parts.filter(function (p) { return !MODS.test(p); });
    if (keys.length !== 1) return keys.length ? 'Use one key plus optional Ctrl, Alt or Shift.' : 'Add a key after the modifier, for example Ctrl+K.';
    if (!KEYS.test(keys[0])) return '"' + keys[0] + '" is not a key the hotkey can use. Try F9 or Ctrl+Shift+K.';
    if (!mods.length && !/^f([1-9]|1[0-9]|2[0-4])$/i.test(keys[0])) return 'A single letter or number would trigger while you type. Use an F-key, or add Ctrl, Alt or Shift.';
    return '';
  }
  root.sixHotkey = { validateHotkey: validateHotkey };
})(typeof window !== 'undefined' ? window : globalThis);
