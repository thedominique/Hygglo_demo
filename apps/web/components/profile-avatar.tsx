import { avatarColour, avatarInitials, AVATAR_TEXT } from "../lib/profile-avatar";
import styles from "./profile-avatar.module.css";

/** Circular coloured initials for a signed-in profile. Decorative (aria-hidden): the name is always exposed by the surrounding text or label. */
export function ProfileAvatar({ id, name, size = "sm" }: { id: string; name: string; size?: "sm" | "lg" }) {
  return <span className={`${styles.avatar} ${size === "lg" ? styles.lg : ""}`} style={{ background: avatarColour(id), color: AVATAR_TEXT }} aria-hidden="true" data-profile-avatar="">{avatarInitials(name)}</span>;
}
