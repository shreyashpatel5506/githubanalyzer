/**
 * Finds a PayPal payment and activates the plan it paid for, if that is missing.
 *
 *   node --env-file=.env.local scripts/reconcile-paypal.mjs <ORDER_OR_CAPTURE_ID>
 *   node --env-file=.env.local scripts/reconcile-paypal.mjs <ORDER_OR_CAPTURE_ID> --apply
 *
 * Without --apply nothing is written. See CUSTOMER_PAYMENT_RECOVERY.md.
 */
import './ts-loader.mjs';

const args = process.argv.slice(2);
const known = ['--apply', '--accept-amount'];
const ids = args.filter((arg) => !arg.startsWith('--'));
const unknown = args.filter((arg) => arg.startsWith('--') && !known.includes(arg));

if (ids.length !== 1 || unknown.length > 0) {
    if (unknown.length > 0) console.error(`Unknown option: ${unknown.join(', ')}`);
    console.error('Usage: node --env-file=.env.local scripts/reconcile-paypal.mjs <ORDER_OR_CAPTURE_ID> [--apply] [--accept-amount]');
    process.exit(2);
}
const required = ['PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET', 'NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];
const missing = required.filter((name) => !process.env[name]);
if (missing.length > 0) {
    console.error(`Missing environment variables: ${missing.join(', ')}`);
    process.exit(2);
}

const apply = args.includes('--apply');
try {
    const { getPayPalEnvironment } = await import('../app/lib/paypal.ts');
    const { reconcilePayment } = await import('../app/lib/reconcile.ts');
    const { createAdminClient } = await import('../app/lib/supabase.ts');

    console.log(`PayPal environment: ${getPayPalEnvironment()}`);
    console.log(apply ? 'Mode: APPLY (changes are saved)' : 'Mode: dry run (nothing is changed)');
    if (!process.env.PAYPAL_MERCHANT_ID) {
        console.log('Note: PAYPAL_MERCHANT_ID is not set, so the receiving account is not checked.');
    }

    const report = await reconcilePayment(createAdminClient(), ids[0].trim(), {
        apply, acceptAmount: args.includes('--accept-amount'),
    });
    console.log('');
    for (const [name, value] of Object.entries(report)) {
        console.log(`${name.padEnd(14)} ${value !== null && typeof value === 'object' ? JSON.stringify(value) : value}`);
    }
    if (!apply && (report.action === 'activate' || report.action === 'record_refund')) {
        console.log('\nRun the same command with --apply to save this.');
    }
    if (report.action === 'manual_review' || (apply && report.result && !report.applied)) process.exitCode = 1;
} catch (error) {
    console.error(`Failed: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
}
