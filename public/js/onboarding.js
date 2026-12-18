// Pure "getting started" checklist for a business owner (no DOM, no Firebase).
// Order: service -> staff (and assign the service) -> working hours -> share the public page.
// Everything is derived from data that already exists; only the "shared" flag is remembered by the browser.

const isActive = (x) => x && x.active !== false;                    // missing flag counts as active, like the rest of the app

export function hasOpenDay(hours) {
    return Object.values(hours || {}).some((d) => d && !d.closed && d.open && d.close);
}

// A service is bookable when it is active and at least one ACTIVE staff member offers it.
export function bookableServices(services, staff) {
    return Object.entries(services || {}).filter(([, v]) => isActive(v) && Object.keys(v.staffIds || {}).some((sid) => isActive((staff || {})[sid])));
}

/**
 * @param {{services?:object, staff?:object, hours?:object, status?:string, shared?:boolean, bid:string, slug?:string}} p
 * @returns {{steps:Array, done:number, total:number, complete:boolean, visible:boolean}}
 */
export function checklist({ bid, services, staff, hours, status, shared }) {
    const svcActive = Object.values(services || {}).filter(isActive);
    const staffActive = Object.values(staff || {}).filter(isActive);
    const bookable = bookableServices(services, staff);
    const base = `#/dashboard/${bid}`;
    const steps = [
        { id: 'service', title: 'Hizmet ekleyin', done: svcActive.length > 0, href: `${base}/services`, action: 'Hizmet ekle',
          hint: 'Örnek: Saç kesimi, 30 dk, 250 ₺.' },
        { id: 'staff', title: 'Çalışan ekleyin ve hizmete atayın', done: bookable.length > 0, href: staffActive.length && svcActive.length ? `${base}/services` : `${base}/staff`,
          action: staffActive.length ? 'Hizmete ata' : 'Çalışan ekle',
          hint: staffActive.length && svcActive.length && !bookable.length
              ? 'Çalışanınız hazır. Hizmetinizi düzenleyip bu çalışanı seçin; aksi halde müşteriler hizmeti göremez.'
              : 'Tek başınıza çalışıyorsanız kendinizi ekleyin.' },
        { id: 'hours', title: 'Çalışma saatlerini belirleyin', done: hasOpenDay(hours), href: `${base}/settings`, action: 'Saatleri belirle',
          hint: 'Saatleri kaydedene kadar müşteriler müsait saat göremez.' },
        { id: 'share', title: 'İşletme sayfanızı paylaşın', done: !!shared, href: `#/dashboard/${bid}`, action: 'Bağlantıyı kopyala',
          blocked: status !== 'approved',
          hint: status === 'approved' ? 'Bağlantıyı müşterilerinize gönderin veya Instagram biyografinize ekleyin.' : 'Başvurunuz onaylanınca sayfanız yayına girer ve paylaşabilirsiniz.' }
    ];
    const done = steps.filter((s) => s.done).length;
    const firstOpen = steps.find((s) => !s.done && !s.blocked);
    steps.forEach((s) => { s.current = s === firstOpen; });
    return { steps, done, total: steps.length, complete: done === steps.length, visible: done < steps.length };
}
