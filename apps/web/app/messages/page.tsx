import { redirect } from "next/navigation";

// Messaging is paused: the old inbox route sends people to their booking requests.
export default function MessagesPage() { redirect("/account/requests"); }
