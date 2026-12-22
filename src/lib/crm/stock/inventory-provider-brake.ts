/**
 * The brake on reading ERP's inventory as CRM's stock system (Inflect Business
 * P25.3c). A plain constant in a leaf module, so releasing or pulling it is a
 * reviewed one-line diff and never an environment variable.
 *
 * While it is `false` no workspace is offered the ERP provider: a connection
 * to it cannot be added or used again, and one that exists reads nothing (each
 * read answers `NOT_OFFERED`). What was mirrored before stays. Pulling it is
 * the rollback; stopping the connection and going back to another provider
 * needs no release at all.
 *
 * Release it only after every running container knows the provider value
 * (migration `20261223190900_crm_stock_provider_erp_value`), because an older
 * one fails every read of a connection that carries it.
 */
export const CRM_ERP_STOCK_PROVIDER_ACTIVE: boolean = false;
