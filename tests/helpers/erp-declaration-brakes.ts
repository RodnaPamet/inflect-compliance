/** The declaration brakes a test moves (Inflect Business P24). The handoff is off in production. */
export const payrollBrakes = { dispatch: true, prepare: true, payments: true };

export const mockedBrakes = () => ({
    get ERP_DECLARATION_DISPATCH_ACTIVE() { return payrollBrakes.dispatch; },
    get ERP_DECLARATION_PREPARE_ACTIVE() { return payrollBrakes.prepare; },
    get ERP_DECLARATION_PAYMENTS_ACTIVE() { return payrollBrakes.payments; },
});
