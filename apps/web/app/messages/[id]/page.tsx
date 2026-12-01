import { redirect } from "next/navigation";

// Messaging is paused: old conversation links go to booking requests.
export default function MessageThreadPage() { redirect("/account/requests"); }
