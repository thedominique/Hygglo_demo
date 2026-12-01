/** English copy from validity flags only: never expose values or browser-localized messages. */
export function validationMessage(validity: ValidityState, type = "text"): string {
  if (validity.valueMissing) return "Please complete this required field.";
  if (validity.typeMismatch) return type === "email" ? "Please enter a valid email address." : type === "url" ? "Please enter a valid web address." : "Please enter a value in the requested format.";
  if (validity.badInput) return "Please enter a valid number.";
  if (validity.rangeUnderflow) return "Please enter a value at or above the minimum.";
  if (validity.rangeOverflow) return "Please enter a value at or below the maximum.";
  if (validity.stepMismatch) return "Please enter a value that matches the allowed increment.";
  if (validity.tooShort) return "Please enter more characters to meet the minimum length.";
  if (validity.tooLong) return "Please shorten this value to meet the maximum length.";
  if (validity.patternMismatch) return "Please use the requested format.";
  return "Please check this field before continuing.";
}

export const VALIDATION_WARNING_MS = 4000;
type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
type ErrorRecord = { node: HTMLElement; previousInvalid: string | null };

/** Suppress only native bubbles, not HTML constraints or the browser's submit gate. */
export function installFormValidation(doc: Document, classes: { warning: string; description: string }) {
  const win = doc.defaultView!;
  const records = new Map<Field, ErrorRecord>();
  const warning = doc.createElement("div");
  warning.className = classes.warning;
  warning.dataset.formValidationWarning = "";
  warning.setAttribute("role", "alert");
  warning.setAttribute("aria-atomic", "true");
  warning.hidden = true;
  doc.body.append(warning);
  let serial = 0, timer: ReturnType<typeof setTimeout> | undefined;
  let active: Field | null = null, first: Field | null = null, disposed = false;
  const hide = () => { warning.hidden = true; active = null; clearTimeout(timer); };
  const isField = (target: EventTarget | null): target is Field => target instanceof win.HTMLInputElement || target instanceof win.HTMLSelectElement || target instanceof win.HTMLTextAreaElement;
  const clear = (field: Field) => {
    const record = records.get(field);
    if (!record) return;
    const ids = (field.getAttribute("aria-describedby") || "").split(/\s+/).filter(id => id && id !== record.node.id);
    if (ids.length) field.setAttribute("aria-describedby", ids.join(" ")); else field.removeAttribute("aria-describedby");
    if (field.getAttribute("aria-invalid") === "true") {
      if (record.previousInvalid === null) field.removeAttribute("aria-invalid"); else field.setAttribute("aria-invalid", record.previousInvalid);
    }
    record.node.remove(); records.delete(field);
    if (active === field) hide();
  };
  const describe = (field: Field) => {
    let record = records.get(field);
    if (!record) {
      const node = doc.createElement("span");
      do { node.id = `form-validation-error-${++serial}`; } while (doc.getElementById(node.id));
      node.className = classes.description;
      record = { node, previousInvalid: field.getAttribute("aria-invalid") };
      records.set(field, record);
      doc.body.append(node);
      field.setAttribute("aria-describedby", [field.getAttribute("aria-describedby"), node.id].filter(Boolean).join(" "));
    }
    field.setAttribute("aria-invalid", "true");
    record.node.textContent = validationMessage(field.validity, field.type);
    return record.node.textContent;
  };
  const position = () => {
    if (!active || warning.hidden) return;
    const rect = active.getBoundingClientRect();
    const viewport = win.visualViewport;
    const left = viewport?.offsetLeft ?? 0, top = viewport?.offsetTop ?? 0;
    const width = viewport?.width ?? win.innerWidth, height = viewport?.height ?? win.innerHeight;
    warning.style.maxWidth = `${Math.max(0, Math.min(340, width - 24))}px`;
    const box = warning.getBoundingClientRect();
    warning.style.left = `${Math.max(left + 12, Math.min(rect.left, left + width - box.width - 12))}px`;
    const below = rect.bottom + 8;
    warning.style.top = `${Math.max(top + 12, Math.min(below + box.height <= top + height - 12 ? below : rect.top - box.height - 8, top + height - box.height - 12))}px`;
  };
  const invalid = (event: Event) => {
    if (!isField(event.target)) return;
    event.preventDefault();
    describe(event.target);
    if (first) return; // one focus/announcement per synchronous validation pass
    first = event.target;
    // A task boundary batches all invalid events, including browser microtask checkpoints.
    setTimeout(() => {
      const field = first; first = null;
      if (disposed || !field?.isConnected || field.validity.valid) return;
      active = field;
      warning.hidden = true;
      warning.textContent = "";
      field.focus();
      warning.textContent = describe(field);
      warning.hidden = false;
      position();
      clearTimeout(timer);
      timer = setTimeout(hide, VALIDATION_WARNING_MS);
    });
  };
  const input = (event: Event) => {
    if (!isField(event.target) || !records.has(event.target)) return;
    if (event.target.validity.valid) clear(event.target);
    else {
      const message = describe(event.target);
      if (active === event.target) { warning.textContent = message; position(); }
    }
  };
  const observer = new win.MutationObserver(() => {
    for (const field of records.keys()) if (!field.isConnected) clear(field);
  });
  observer.observe(doc.body, { childList: true, subtree: true });
  doc.addEventListener("invalid", invalid, true);
  doc.addEventListener("input", input, true);
  doc.addEventListener("change", input, true);
  doc.addEventListener("scroll", position, true);
  win.addEventListener("resize", position);
  win.visualViewport?.addEventListener("resize", position);
  win.visualViewport?.addEventListener("scroll", position);
  return () => {
    disposed = true; hide(); observer.disconnect();
    doc.removeEventListener("invalid", invalid, true);
    doc.removeEventListener("input", input, true);
    doc.removeEventListener("change", input, true);
    doc.removeEventListener("scroll", position, true);
    win.removeEventListener("resize", position);
    win.visualViewport?.removeEventListener("resize", position);
    win.visualViewport?.removeEventListener("scroll", position);
    for (const field of records.keys()) clear(field);
    warning.remove();
  };
}
