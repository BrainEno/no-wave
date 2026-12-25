/**
 * Bounded-Cardinality Prometheus Observability Collector for Newsletter Delivery
 * and Editorial Calendar Operations.
 */

export type DeliveryEventKind = 'sent' | 'delivered' | 'hard_bounce' | 'soft_bounce' | 'complaint' | 'unsubscribe';

export interface NewsletterMetricsSnapshot {
  events: Record<DeliveryEventKind, number>;
  circuitBreakerTrips: number;
  calendarExportsTotal: number;
  hardBounceRate: number;
  complaintRate: number;
}

export class NewsletterObservabilityCollector {
  private readonly events: Record<DeliveryEventKind, number> = {
    sent: 0,
    delivered: 0,
    hard_bounce: 0,
    soft_bounce: 0,
    complaint: 0,
    unsubscribe: 0,
  };
  private circuitBreakerTrips = 0;
  private calendarExportsTotal = 0;

  recordDeliveryEvent(kind: DeliveryEventKind, count = 1): void {
    this.events[kind] += Math.max(0, Math.trunc(count));
  }

  recordCircuitBreakerTrip(): void {
    this.circuitBreakerTrips += 1;
  }

  recordCalendarExport(): void {
    this.calendarExportsTotal += 1;
  }

  snapshot(): NewsletterMetricsSnapshot {
    const hardBounceRate =
      this.events.sent > 0 ? Number((this.events.hard_bounce / this.events.sent).toFixed(4)) : 0;
    const complaintRate =
      this.events.delivered > 0 ? Number((this.events.complaint / this.events.delivered).toFixed(4)) : 0;

    return {
      events: { ...this.events },
      circuitBreakerTrips: this.circuitBreakerTrips,
      calendarExportsTotal: this.calendarExportsTotal,
      hardBounceRate,
      complaintRate,
    };
  }

  toPrometheusText(): string {
    const snap = this.snapshot();
    const lines: string[] = [
      '# HELP nowave_newsletter_delivery_events_total Newsletter delivery pipeline events by kind.',
      '# TYPE nowave_newsletter_delivery_events_total counter',
      `nowave_newsletter_delivery_events_total{kind="sent"} ${snap.events.sent}`,
      `nowave_newsletter_delivery_events_total{kind="delivered"} ${snap.events.delivered}`,
      `nowave_newsletter_delivery_events_total{kind="hard_bounce"} ${snap.events.hard_bounce}`,
      `nowave_newsletter_delivery_events_total{kind="soft_bounce"} ${snap.events.soft_bounce}`,
      `nowave_newsletter_delivery_events_total{kind="complaint"} ${snap.events.complaint}`,
      `nowave_newsletter_delivery_events_total{kind="unsubscribe"} ${snap.events.unsubscribe}`,
      '# HELP nowave_newsletter_hard_bounce_rate Current newsletter hard bounce ratio.',
      '# TYPE nowave_newsletter_hard_bounce_rate gauge',
      `nowave_newsletter_hard_bounce_rate ${snap.hardBounceRate}`,
      '# HELP nowave_newsletter_complaint_rate Current newsletter spam complaint ratio.',
      '# TYPE nowave_newsletter_complaint_rate gauge',
      `nowave_newsletter_complaint_rate ${snap.complaintRate}`,
      '# HELP nowave_newsletter_circuit_breaker_trips_total Total times newsletter dispatch was halted by deliverability guardrails.',
      '# TYPE nowave_newsletter_circuit_breaker_trips_total counter',
      `nowave_newsletter_circuit_breaker_trips_total ${snap.circuitBreakerTrips}`,
      '# HELP nowave_editorial_calendar_ics_exports_total Total RFC 5545 editorial calendar exports.',
      '# TYPE nowave_editorial_calendar_ics_exports_total counter',
      `nowave_editorial_calendar_ics_exports_total ${snap.calendarExportsTotal}`,
    ];
    return `${lines.join('\n')}\n`;
  }
}
