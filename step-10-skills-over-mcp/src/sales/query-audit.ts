import {
  FIND_CUSTOMER,
  FIND_PRODUCT,
  INSERT_ORDER,
  INSERT_ORDER_ITEM,
} from "./create-order";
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
  ...Object.fromEntries(
    Object.entries(QUESTIONS).map(([id, question]) => [
      `question_${id}`,
      question.normalized,
    ]),
  ),
};
