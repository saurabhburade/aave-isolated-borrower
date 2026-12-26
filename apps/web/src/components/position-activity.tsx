'use client';

import { useState } from 'react';
import type { Position } from '@/lib/domain';
import { getNetwork } from '@/lib/networks';
import { formatAmount, shortAddress } from '@/lib/utils';
import { Button } from './ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';

const pageSize = 10;

export function PositionActivity({
  chainId,
  positions,
}: {
  chainId: number;
  positions: Position[];
}) {
  const [limit, setLimit] = useState(pageSize);
  const explorer = getNetwork(chainId)?.explorerUrl;
  const activity = positions
    .flatMap((position) =>
      position.activity.map((event) => ({ ...event, account: position.account })),
    )
    .sort(
      (a, b) =>
        Number(b.blockNumber) - Number(a.blockNumber) ||
        Number(b.id.split(':').at(-1)) - Number(a.id.split(':').at(-1)),
    );

  return (
    <section className="portfolio-positions-card" aria-labelledby="position-activity-title">
      <div className="portfolio-section-head">
        <h2 id="position-activity-title">Position activity</h2>
      </div>
      {activity.length ? (
        <Table className="portfolio-positions-table" aria-labelledby="position-activity-title">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Action</TableHead>
              <TableHead scope="col">Account</TableHead>
              <TableHead scope="col">Amount</TableHead>
              <TableHead scope="col">Transaction</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {activity.slice(0, limit).map((event) => (
              <TableRow key={event.id}>
                <TableCell>{event.kind}</TableCell>
                <TableCell title={event.account}>{shortAddress(event.account)}</TableCell>
                <TableCell title={event.amount}>
                  {event.amount === undefined
                    ? (event.assetSymbol ?? '—')
                    : `${formatAmount(event.amount)} ${event.assetSymbol ?? ''}`}
                </TableCell>
                <TableCell>
                  {explorer ? (
                    <a
                      href={`${explorer}/tx/${event.transactionHash}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`View transaction ${event.transactionHash}`}
                    >
                      {event.timestamp
                        ? new Date(event.timestamp).toLocaleString()
                        : `Block ${event.blockNumber}`}
                    </a>
                  ) : (
                    `Block ${event.blockNumber}`
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <div className="portfolio-empty">No position activity yet.</div>
      )}
      {activity.length > limit ? (
        <div className="portfolio-pagination">
          <Button variant="ghost" size="sm" onClick={() => setLimit(limit + pageSize)}>
            Show more activity
          </Button>
        </div>
      ) : null}
    </section>
  );
}
