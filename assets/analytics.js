// Wailea Photo analytics — keeps the existing GA4 property and avoids sending PII.
(function () {
  const MEASUREMENT_ID = 'G-SLQVD34D32';

  window.dataLayer = window.dataLayer || [];
  window.gtag = window.gtag || function () { window.dataLayer.push(arguments); };
  window.gtag('js', new Date());
  window.gtag('config', MEASUREMENT_ID);
  // Google Ads (account 588-134-7291): wedding bookings are reported as the
  // "Wedding booking (deposit paid)" conversion for the Maui Wedding Package campaign.
  const ADS_ID = 'AW-17065141251';
  const ADS_WEDDING_BOOKING = 'AW-17065141251/U1TKCPWrlbIdEIPIpck_';
  // Lead conversions (secondary actions in Google Ads, reported under "All conv."):
  // a tap on a phone, text or email link or a submitted inquiry, and the start of a booking.
  const ADS_CONTACT = 'AW-17065141251/2MWHCJHT3cIdEIPIpck_';
  const ADS_BOOKING_START = 'AW-17065141251/TALHCJTT3cIdEIPIpck_';
  const adsSent = {};
  function adsLead(sendTo) {
    if (adsSent[sendTo]) return;
    adsSent[sendTo] = true;
    window.gtag('event', 'conversion', { send_to: sendTo, value: 1.0, currency: 'USD' });
  }
  window.gtag('config', ADS_ID);

  const tag = document.createElement('script');
  tag.async = true;
  tag.src = `https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}`;
  document.head.appendChild(tag);

  window.waileaTrack = function (eventName, parameters) {
    const params = parameters || {};
    window.gtag('event', eventName, params);

    if (eventName === 'contact_us') adsLead(ADS_CONTACT);
    if (eventName === 'booking_start') adsLead(ADS_BOOKING_START);

    if (eventName === 'purchase' && (params.session_type === 'wedding-elopement' || params.session_type === 'elopement-photography')) {
      window.gtag('event', 'conversion', {
        send_to: ADS_WEDDING_BOOKING,
        value: params.value,
        currency: params.currency || 'USD',
        transaction_id: params.transaction_id || '',
      });
    }

    // Mirror key funnel events to the Meta/Facebook Pixel (fb-pixel.js) using
    // Meta's standard event names, so Ads Manager can build conversion
    // campaigns off the same funnel GA4 tracks.
    if (typeof window.fbq === 'function') {
      if (eventName === 'booking_start') {
        window.fbq('track', 'Lead', { content_name: params.session_type || 'session', content_category: 'booking_start' });
      } else if (eventName === 'begin_checkout') {
        window.fbq('track', 'InitiateCheckout', {
          value: params.value,
          currency: params.currency || 'USD',
          content_ids: [params.session_type],
          content_type: 'product',
        });
      } else if (eventName === 'purchase') {
        window.fbq('track', 'Purchase', {
          value: params.value,
          currency: params.currency || 'USD',
          content_ids: [params.session_type],
          content_type: 'product',
        });
      } else if (eventName === 'promo_redeemed') {
        window.fbq('trackCustom', 'PromoRedeemed', {
          promo: params.promo,
          value: params.value,
          currency: params.currency || 'USD',
        });
      }
    }

    // Mirror the same funnel to the Pinterest Tag (pinterest-tag.js) using
    // Pinterest's standard event names.
    if (typeof window.pintrk === 'function') {
      if (eventName === 'booking_start') {
        window.pintrk('track', 'lead', { lead_type: params.session_type || 'session' });
      } else if (eventName === 'begin_checkout') {
        window.pintrk('track', 'addtocart', {
          value: params.value,
          currency: params.currency || 'USD',
          line_items: [{ product_id: params.session_type, product_name: params.session_type }],
        });
      } else if (eventName === 'purchase') {
        window.pintrk('track', 'checkout', {
          value: params.value,
          currency: params.currency || 'USD',
          order_id: params.transaction_id,
          line_items: [{ product_id: params.session_type, product_name: params.session_type }],
        });
      } else if (eventName === 'promo_redeemed') {
        window.pintrk('track', 'custom', { event_name: 'PromoRedeemed', promo: params.promo });
      }
    }
  };

  document.addEventListener('click', (event) => {
    const link = event.target.closest('a[href]');
    if (!link) return;
    const contact = /^(tel|sms|mailto):/i.exec(link.getAttribute('href') || '');
    if (contact) {
      window.waileaTrack('contact_click', {
        method: contact[1].toLowerCase(),
        link_location: window.location.pathname,
      });
      adsLead(ADS_CONTACT);
      return;
    }
    const experience = link.getAttribute('data-analytics-content');
    if (experience) {
      window.waileaTrack('select_content', {
        content_type: 'photo_experience',
        item_id: experience,
        link_location: window.location.pathname,
      });
    }
    let url;
    try { url = new URL(link.href, window.location.href); } catch (_) { return; }
    if (url.hostname === 'waileaportrait.as.me') {
      window.waileaTrack('booking_start', {
        booking_system: 'acuity',
        link_location: window.location.pathname,
      });
    }
  });
})();
