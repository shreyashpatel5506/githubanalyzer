/** What a rule means for the people who use the software, and how to check the repair. Written for a busy reader. */
type Guide = { title: string; consequence: string; verify: string };

const GUIDES: Record<string, Guide> = {
    ASSIGNMENT_IN_CONDITION: { title: 'Changes a value instead of comparing it', consequence: 'The same branch runs for everyone, and the value is overwritten for the code that follows.', verify: 'Call the function with a value that should fail the check, and confirm that it does.' },
    INDEX_PAST_END: { title: 'Reads past the last item', consequence: 'The result is undefined, so people see a missing value or the next line throws an error.', verify: 'Run it with a list of one item and confirm that you get that item.' },
    PAGINATION_GAP: { title: 'Some items are on no page', consequence: 'People cannot reach some of their records, and nothing tells them.', verify: 'With 21 items and 10 per page: page 1 starts at item 1, page 3 has exactly one item, and no item appears twice.' },
    EMPTY_CATCH: { title: 'Hides an error', consequence: 'When this fails, the code goes on as if it had worked, and nobody finds out.', verify: 'Make the inner call fail once and confirm that the error is logged or shown.' },
    PROMISE_WITHOUT_CATCH: { title: 'Nobody handles a failure', consequence: 'A failed request ends silently, and on a server it can stop the process.', verify: 'Make the call fail once and confirm that the error is handled.' },
    AWAIT_IN_LOOP: { title: 'Waits for each item in turn', consequence: 'It gets slower with every item. This is not a fault when the steps must keep their order.', verify: 'Check whether the steps depend on each other. If not, compare the time before and after with many items.' },
    UNGUARDED_ARRAY_ACCESS: { title: 'Expects at least one item', consequence: 'With an empty list this throws an error.', verify: 'Run it with an empty list.' },
    HARDCODED_SECRET: { title: 'A password or key may be in the code', consequence: 'Everyone who can read the repository can use it, also from its history.', verify: 'Make a new key, load it from the environment, and confirm that the old one no longer works.' },
    SQL_INJECTION_RISK: { title: 'Puts a value straight into a database query', consequence: 'If the value comes from a visitor, they can read or change other data.', verify: "Send a value with a quote in it, such as O'Brien, and confirm that it is treated as text." },
    INNER_HTML_ASSIGNMENT: { title: 'Writes text into the page as HTML', consequence: 'If the text comes from a visitor, it can run code in other people\'s browsers.', verify: 'Show the text <b>test</b> and confirm that the tags are visible.' },
    EVAL_USAGE: { title: 'Runs text as code', consequence: 'Any text that reaches this line can do everything your program can.', verify: 'Confirm that the same inputs still work without eval.' },
    NEW_FUNCTION_USAGE: { title: 'Runs text as code', consequence: 'Any text that reaches this line can do everything your program can.', verify: 'Confirm that the same inputs still work without it.' },
    SHELL_COMMAND: { title: 'Runs a command through the shell', consequence: 'Input that reaches it can start other commands.', verify: 'Pass the arguments as a list and run the same command.' },
    BARE_EXCEPT: { title: 'Catches every error', consequence: 'Programming mistakes and stop signals are hidden too.', verify: 'Raise an unexpected error and confirm that it is not swallowed.' },
    OPEN_CORS_CONFIGURATION: { title: 'Any website may call this', consequence: 'Other sites can use the API from a visitor\'s browser.', verify: 'Call it from a domain that is not allowed and confirm that it is refused.' },
    DB_INVALID_RELATIONSHIP: { title: 'Points to a table that was not found', consequence: 'The migration can fail on a new database.', verify: 'Run all migrations on an empty database.' },
};
const LATER: Guide = { title: 'Could be easier to maintain', consequence: 'Nothing is broken for users. Changes here take longer and are easier to get wrong.', verify: 'Run your tests after you tidy it. The behaviour must stay the same.' };
const NAMES: Record<string, string> = {
    LONG_FUNCTION: 'Long function', LARGE_FILE: 'Large file', LARGE_CLASS: 'Large class', DEEP_NESTING: 'Deeply nested code', DUPLICATE_LOGIC: 'Repeated logic',
    EXCESSIVE_CONSOLE_USAGE: 'Many console messages', POSSIBLE_DEAD_CODE: 'Unused name', DB_SELECT_STAR: 'Query reads every column', DB_MISSING_FK_INDEX: 'Column without an index',
    DB_NO_RELATIONSHIPS: 'Table without relationships', DB_ORDER_WITHOUT_LIMIT: 'Sorted query without a limit',
};

export const guideFor = (rule: string): Guide => GUIDES[rule] ?? { ...LATER, title: NAMES[rule] ?? LATER.title };
