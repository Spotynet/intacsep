import { useId } from "react";

/**
 * Props:
 *   label        — string (floating label above)
 *   placeholder  — string
 *   value        — string/number
 *   onChange     — (e) => void  (native input event)
 *   type         — string (default "text")
 *   disabled     — bool
 *   required     — bool
 *   name         — string
 *   id           — string (auto-generated if omitted)
 *   className    — string (extra classes on wrapper)
 *   readOnly     — bool
 *   autoComplete — string
 *   autoFocus    — bool
 *   inputRef     — ref forwarded to the native input
 *   onKeyDown    — (e) => void
 *   spellCheck   — bool
 *   autoCapitalize — string
 *   inputMode    — string
 */
export const TextInput = ({
  label,
  placeholder,
  value,
  onChange,
  type = "text",
  disabled = false,
  required = false,
  name,
  id,
  className,
  readOnly = false,
  autoComplete,
  maxLength,
  autoFocus = false,
  inputRef,
  onKeyDown,
  spellCheck,
  autoCapitalize,
  inputMode,
}) => {
  const autoId = useId();
  const inputId = id || autoId;

  return (
    <div className={`ptext${disabled ? " ptext--disabled" : ""}${className ? ` ${className}` : ""}`}>
      {label && <span className="ptext__label">{label}</span>}
      <input
        ref={inputRef}
        id={inputId}
        type={type}
        name={name}
        className="ptext__control"
        placeholder={placeholder}
        value={value}
        onChange={onChange}
        disabled={disabled}
        required={required}
        readOnly={readOnly}
        autoComplete={autoComplete}
        maxLength={maxLength}
        autoFocus={autoFocus}
        onKeyDown={onKeyDown}
        spellCheck={spellCheck}
        autoCapitalize={autoCapitalize}
        inputMode={inputMode}
      />
    </div>
  );
};

export default TextInput;
