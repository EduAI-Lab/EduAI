/** Private extension endpoint. The common boundary checks transport and method before dispatch. */
import type { LoaderFunctionArgs, ActionFunctionArgs } from "react-router";
import { handleConsumer } from "~/lib/extensions-v1/consumer-http.server";
/** Require the live oauth/link checks, including revocation, on every GET. */
export const loader = ({ request }: LoaderFunctionArgs) => handleConsumer(request, "oauth/link");
/** Require the live oauth/link checks, including revocation, on every POST. */
export const action = ({ request }: ActionFunctionArgs) => handleConsumer(request, "oauth/link");
