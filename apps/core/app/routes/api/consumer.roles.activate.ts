/** Private extension endpoint. The common boundary checks transport and method before dispatch. */
import type { ActionFunctionArgs } from "react-router";
import { handleConsumer } from "~/lib/extensions-v1/consumer-http.server";
/** Require the live roles/activate checks, including revocation, on every POST. */
export const action = ({ request }: ActionFunctionArgs) =>
  handleConsumer(request, "roles/activate");
