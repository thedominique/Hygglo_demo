"use client";

import { useEffect } from "react";
import { installFormValidation } from "../lib/form-validation";

export function FormValidation() {
  useEffect(() => installFormValidation(document, { warning: "form-validation-warning", description: "form-validation-description" }), []);
  return null;
}
