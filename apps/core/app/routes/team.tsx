/** /team has no page of its own; it sends visitors to the development team. */
import { redirect } from "react-router";

export function loader() {
  return redirect("/team/development");
}
