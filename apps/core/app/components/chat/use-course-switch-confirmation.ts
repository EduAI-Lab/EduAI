import type { ConfirmDialogProps } from "@eduai/ui";
import { useCallback, useRef, useState } from "react";
import { useBlocker } from "react-router";
import { CHAT_MESSAGE_INPUT_ID } from "~/components/assistive/active-highlight";

export function useCourseSwitchConfirmation({
  input,
  selectedCourseId,
  chatId,
  onSwitch,
}: {
  input: string;
  selectedCourseId: string | null;
  chatId: string | null;
  onSwitch: (courseId: string | null) => void;
}) {
  const hasDraft = input.trim().length > 0;
  const [pendingCourseId, setPendingCourseId] = useState<string | null>();
  const confirmingPickerSwitch = useRef(false);

  // A course-tray link can unmount the current chat before its picker handles
  // the new course. Same-page handoffs already go through requestCourseChange.
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      hasDraft &&
      !confirmingPickerSwitch.current &&
      currentLocation.pathname !== nextLocation.pathname &&
      nextLocation.pathname === "/chat" &&
      Boolean(new URLSearchParams(nextLocation.search).get("courseId")),
  );

  const requestCourseChange = useCallback(
    (courseId: string | null) => {
      if (courseId === selectedCourseId) return;
      if (hasDraft) {
        setPendingCourseId(courseId);
      } else {
        onSwitch(courseId);
      }
    },
    [hasDraft, selectedCourseId, onSwitch],
  );

  const discardsDraft = Boolean(chatId) || blocker.state === "blocked";
  const dialogProps: ConfirmDialogProps = {
    open: pendingCourseId !== undefined || blocker.state === "blocked",
    title: "Switch courses?",
    description: discardsDraft
      ? "Switching courses will start a new chat and discard your unsent message."
      : "Your unsent message will stay in the message box when you switch courses.",
    confirmLabel: discardsDraft ? "Discard and switch" : "Switch course",
    variant: discardsDraft ? "destructive" : "default",
    closeOnConfirm: false,
    onOpenChange(open) {
      if (open) return;
      setPendingCourseId(undefined);
      if (blocker.state === "blocked") blocker.reset();
    },
    onCloseAutoFocus(event) {
      const composer = document.getElementById(CHAT_MESSAGE_INPUT_ID);
      if (composer) {
        event.preventDefault();
        composer.focus();
      }
    },
    onConfirm() {
      setPendingCourseId(undefined);
      if (blocker.state === "blocked") {
        blocker.proceed();
      } else if (pendingCourseId !== undefined) {
        // The picker's own navigation is part of the switch just confirmed.
        confirmingPickerSwitch.current = true;
        try {
          onSwitch(pendingCourseId);
        } finally {
          confirmingPickerSwitch.current = false;
        }
      }
    },
  };

  return { requestCourseChange, dialogProps };
}
