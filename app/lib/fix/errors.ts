/** A pull request step that was refused. The message is written for the user, and nothing was published. */
export class FixError extends Error {
    constructor(public status: number, public code: string, message: string) {
        super(message);
    }
}
