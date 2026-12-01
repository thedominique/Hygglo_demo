import { redirect } from "next/navigation";

// Private request replies are paused: the old replies inbox goes to booking requests.
export default function RequestsInboxPage() { redirect("/account/requests"); }
