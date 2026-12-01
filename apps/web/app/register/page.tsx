import { RentalRequestRegistration } from "../../components/rental-request-registration";
export const metadata = { title: "Create a fictional demo account | Dominique Demo" };
export default async function RegisterPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  return <RentalRequestRegistration next={typeof query.next === "string" ? query.next : undefined}/>;
}
