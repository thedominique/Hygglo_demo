import AsyncStorage from "@react-native-async-storage/async-storage";

// Only nonsecret UI drafts/preferences. Authentication belongs to the native HttpOnly cookie jar.
const prefix = "dominique.demo.ui.";
function storageKey(key: string): string {
  if (!key || /password|cookie|token|secret|credential|api.?key/i.test(key)) throw new Error("Only nonsecret demo UI drafts may be stored.");
  return prefix + key;
}
export function getStored(key: string): Promise<string | null> { return AsyncStorage.getItem(storageKey(key)); }
export function setStored(key: string, value: string): Promise<void> { return AsyncStorage.setItem(storageKey(key), value); }
export function removeStored(key: string): Promise<void> { return AsyncStorage.removeItem(storageKey(key)); }
