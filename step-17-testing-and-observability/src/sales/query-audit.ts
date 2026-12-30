import {
  FIND_CUSTOMER,
  FIND_PRODUCT,
  INSERT_ORDER,
  INSERT_ORDER_ITEM,
} from "./create-order";
import {
  INSERT_EVENT_QUERY,
  MARK_EVENT_DISPATCHED_QUERY,
  MARK_EVENT_QUEUED_QUERY,
  MONTH_REVENUE_QUERY,
  SELECT_CURRENT_EVENT_SEQ_QUERY,
  SELECT_EVENT_BY_ID_QUERY,
  SELECT_EVENTS_AFTER_CURSOR_QUERY,
  SELECT_PENDING_EVENTS_QUERY,
  SELECT_RECENT_EVENTS_QUERY,
} from "../events/outbox";
import { LIST_ORDERS } from "./orders";
import { QUESTIONS } from "./questions";

/**
 * Every SQL statement that reads or writes business rows, by name.
 *
 * Row-level security hides another company's rows even when a query forgets
 * its company filter, so the data matrix cannot catch that bug. This registry
 * lets test/query-audit.test.ts read the SQL itself and fail when a statement
 * stops naming the company.
 */
export const BUSINESS_QUERIES: Record<string, string> = {
  list_orders: LIST_ORDERS,
  find_customer: FIND_CUSTOMER,
  find_product: FIND_PRODUCT,
  insert_order: INSERT_ORDER,
  insert_order_item: INSERT_ORDER_ITEM,
  event_month_revenue: MONTH_REVENUE_QUERY,
  event_insert: INSERT_EVENT_QUERY,
  event_select_by_id: SELECT_EVENT_BY_ID_QUERY,
  event_pending: SELECT_PENDING_EVENTS_QUERY,
  event_mark_queued: MARK_EVENT_QUEUED_QUERY,
  event_mark_dispatched: MARK_EVENT_DISPATCHED_QUERY,
  event_poll: SELECT_EVENTS_AFTER_CURSOR_QUERY,
  event_current_seq: SELECT_CURRENT_EVENT_SEQ_QUERY,
  event_recent: SELECT_RECENT_EVENTS_QUERY,
  ...Object.fromEntries(
    Object.entries(QUESTIONS).map(([id, question]) => [
      `question_${id}`,
      question.normalized,
    ]),
  ),
};
