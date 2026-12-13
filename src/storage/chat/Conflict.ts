/** Only a confirmed revision mismatch makes staged media safe to discard. */
export class ChatConflict extends Error {
  constructor() {
    super(
      "This conversation changed in another window. Reopen it before saving.",
    );
  }
}
