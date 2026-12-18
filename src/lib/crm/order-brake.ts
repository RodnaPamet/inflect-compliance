/**
 * The brake on CRM's sales orders (Inflect Business P10). A leaf module, so a
 * rehearsal can hold it without editing the usecase.
 *
 * `CRM_ORDER_CREATION_ACTIVE` false stops opening new sales orders (409
 * `CRM_ORDER_CREATION_PAUSED`). It never stops reading an order, confirming or
 * cancelling one already open, or offering a confirmed one to finance: the
 * rollback keeps every confirmation and document link that exists, and a
 * workspace that requires orders keeps refusing a direct offer whatever the
 * brake says.
 */
export const CRM_ORDER_CREATION_ACTIVE = true;
