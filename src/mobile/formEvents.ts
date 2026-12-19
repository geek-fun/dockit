// Let the IME confirm a candidate while ignoring the implicit form submission.
export const formEvents = (submit: () => void) => {
  let selecting = false;
  return {
    keydown(event: KeyboardEvent) {
      selecting = event.key === 'Enter' && (event.isComposing || event.keyCode === 229);
    },
    keyup() {
      selecting = false;
    },
    focusout() {
      selecting = false;
    },
    submit(event: SubmitEvent) {
      event.preventDefault();
      if (!selecting) submit();
    },
  };
};
