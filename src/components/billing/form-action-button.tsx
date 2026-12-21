"use client";

import type { ComponentProps } from "react";
import { useFormStatus } from "react-dom";

import { Button } from "@/components/ui/button";

/**
 * Submit button of a form with several server actions (one `formAction` per
 * button, e.g. the client groups on /billing). While the form submits, every
 * button is disabled but only the clicked one shows the spinner and its
 * pending text. The clicked button is recognised by its action — React does
 * not post the name/value of a button that carries a function formAction, so
 * every button of the form needs its own action.
 */
export function FormActionButton({
  formAction,
  pendingLabel,
  ...props
}: Omit<ComponentProps<typeof Button>, "type" | "pending">) {
  const { pending, action } = useFormStatus();
  const isMine = pending && action === formAction;
  return (
    <Button
      {...props}
      type="submit"
      formAction={formAction}
      pending={pending}
      showPendingIndicator={isMine}
      pendingLabel={isMine ? pendingLabel : undefined}
    />
  );
}
