# Çok İşletmeli Randevu Platformu – Teknik Geliştirme Planı

Durum: **Uygulandı** (Aşama 0–13 tamamlandı; testler yalnızca yerel Emulator'de çalışır, bu depo hiçbir canlı Firebase projesine bağlanmaz).
Teknoloji: Vanilla HTML/CSS/JS, Firebase Auth, Realtime Database (RTDB), Hosting. Yeni teknoloji eklenmez (tek istisna: yalnızca test için geliştirme bağımlılıkları, bkz. §7).

## 0. Verilmesi gereken iki karar

| Karar | Öneri | Etkisi |
|---|---|---|
| Cloud Functions (Blaze planı) kullanılsın mı? | **Hayır, ilk sürümde kullanma.** Tasarım yalnızca RTDB kurallarıyla güvenli olacak şekilde yapıldı. | Bildirim e-postası/SMS, otomatik temizlik, yönetici rolünü "custom claim" yapma ileride Functions ile eklenir. |
| Müşteri girişi nasıl olsun? | E-posta/şifre (+ ileride Google). Misafir randevu yok. | "Kendi randevularını takip" için kimlik şart; kötüye kullanım da azalır. |

Ayrıca **ayrı bir Firebase projesi (staging)** açılmasını şiddetle öneriyorum: geliştirme ve deneme canlı veritabanına hiç dokunmadan yapılır. Hosting "preview channel" yeterli değil, çünkü aynı canlı veritabanına bağlanır.

## 1. Mevcut durum (inceleme özeti)

- Tek işletme: berberler (Çağlar, Mehmet, A) ve saatler (09–20) HTML/JS içine gömülü.
- Veri: `slots/{berber}/{HHMM}` (herkese açık doluluk), `randevular/{berber}/{HHMM}` (yalnızca yönetici). **Tarih yok**, hizmet/fiyat/süre yok, müşteri hesabı yok.
- Kimlik: tek yönetici (rules içindeki UID). Dinamik kural/rol yok.
- Canlı site = kaynak koddan önceki sürüm (kontrol edildi, birebir aynı). Canlıdaki DB kuralları görülmedi.

## 2. Roller ve yetkiler

Rol bilgisi **veritabanında** tutulur ve kurallarda `root.child(...)` ile okunur (Functions gerektirmez).

| Rol | Nasıl belirlenir | Yapabilecekleri |
|---|---|---|
| Ziyaretçi (girişsiz) | – | Onaylı işletmeleri, hizmet/çalışan/fiyat/saat ve doluluk bilgisini okur. Randevu alamaz. |
| Müşteri | Giriş yapmış herhangi kullanıcı | Kendi profilini düzenler; onaylı işletmede randevu oluşturur; **yalnızca kendi** randevularını okur, iptal/erteler (politika süresi içinde). |
| Çalışan | `businessMembers/{bid}/{uid}.role = "staff"` + `staffId` | Yalnızca kendi `staffId`'sine ait randevuları görür/iptal eder; kendi çalışma saatlerini ve izinlerini düzenler (işletme sahibi bu yetkiyi kapatabilir). Başka çalışanın verisini göremez. |
| İşletme sahibi | `businessMembers/{bid}/{uid}.role = "owner"` | Yalnızca **kendi** `bid` altında: profil, çalışan, hizmet, fiyat, saatler, tüm randevular. `status` alanını değiştiremez. |
| Platform yöneticisi | `platformAdmins/{uid} = true` (konsoldan elle eklenir) | İşletme başvurusunu onaylar/askıya alır, tüm işletmeleri okur. Müşteri randevu içeriğini **ne doğrudan ne dolaylı okuyabilir**: çalışan eşleştirmesi, işletme üyeliği, `userBusinesses` ve `slugs` kayıtlarında yalnızca **silebilir**, yeni kayıt yazamaz (en az yetki ilkesi; Aşama 12). |

Önemli kural: Bir kullanıcının kendi rolünü yazma yetkisi yoktur (platform yöneticisi dahil). `businessMembers` içine owner'ı yalnızca işletmeyi *ilk oluşturan* kişi, işletme yaratılırken yazabilir; sonrasında sadece owner çalışan ekler.

## 3. Önerilen veritabanı yapısı

Kural: her işletmeye ait her şey `.../{bid}` altındadır; kurallar `$bid`'e göre yetkilendirir. Veri sığ ve denormalize tutulur (RTDB'de sorgu sınırlı).

```
platformAdmins/{uid}: true

users/{uid}                          // okuma/yazma: yalnızca kendisi
  displayName, phone, createdAt

slugs/{slug}: bid                    // benzersiz URL; create-only
businessStatus/{bid}: "pending" | "approved" | "suspended"   // yazma: yalnızca platform yöneticisi
directory/{bid}                      // herkese açık arama listesi (yalnızca onaylılar)
  name, slug, city, category, logoUrl?

businesses/{bid}/
  profile:  name, slug, description, address, city, phone, category, timezone, ownerUid
            // okuma: status=="approved" ise herkes; owner/admin her zaman
  settings: slotMinutes (15|30), cancelWindowHours, maxAdvanceDays
  services/{svcId}:  name, price, durationMin, active, staffIds{staffId:true}
  staff/{staffId}:   name, active, uid?            // uid: giriş yapabilen çalışan
  hours/{staffId}/{weekday 0-6}: {open:"09:00", close:"18:00"} | null
  timeOff/{staffId}/{yyyymmdd}: true

businessMembers/{bid}/{uid}: {role:"owner"|"staff", staffId?}
userBusinesses/{uid}/{bid}: role      // kullanıcının hangi işletmelerde yetkili olduğu (panel yönlendirmesi)

appointments/{bid}/{staffId}/{apptId}   // owner: bid düzeyinde okur; çalışan: yalnızca kendi staffId düğümünü
  customerUid, customerName, customerPhone,
  serviceId, serviceName, price, durationMin,   // fiyat/süre randevu anındaki anlık görüntü
  date:"yyyymmdd", start:"HHMM", cells:{c0:"HHMM", c1:...}, cellCount,
  status:"booked"|"cancelled"|"completed", createdAt, updatedAt

customerAppointments/{uid}/{apptId}: {bid, staffId, businessName, serviceName, date, start, status}
                                        // müşteri okur; "randevularım" ekranı bunu dinler

slotLocks/{bid}/{staffId}/{yyyymmdd}/{HHMM}: apptId
                                        // herkese açık okuma (doluluk), kişisel veri YOK
```

### Çakışmasız randevu (en kritik kısım)
RTDB'de transaction yerine **çok yollu atomik `update()`** kullanılır: tek çağrıda `appointments`, `customerAppointments` ve ilgili tüm `slotLocks` hücreleri yazılır; herhangi biri reddedilirse **hepsi** reddedilir.
- Süre `slotMinutes` hücrelerine bölünür (ör. 45 dk / 15 → 3 hücre). Her hücre bir `slotLocks` anahtarıdır.
- Kural: `slotLocks/.../$hhmm` yalnızca `!data.exists()` ise yazılabilir (create-only) → aynı hücreye iki randevu yazılamaz.
- Hücre sayısının hizmet süresine uyduğunu kurallar doğrular: randevu kaydındaki `cells/c0..cN` her biri için `root.child('slotLocks/…/'+cells.cK).val() === $apptId` koşulu (kurallarda `root` yazma sonrası durumu gösterir) ve `cellCount == ceil(durationMin/slotMinutes)` (süre, hizmet kaydından `root` ile okunur). Böylece istemci "süreyi kısa göstererek" komşu hücreyi çalamaz. Üst sınır (ör. 8 hücre) kuralda sabit açılır.
- Çalışma saatleri/izin günü/geçmiş zaman kontrolü: kural `now` ve `hours` düğümünü okuyarak doğrular; kurallarla ifade edilemeyen (ör. saat aritmetiği) kısımlar için **sınır testi ile** kapsam belirlenir. Bunun *tam* garantisi ancak Cloud Functions ile mümkündür; bu risk bilinçli kabul edilir ve belgelenir (kötü niyetli müşteri en kötü ihtimalle çalışma saati dışında/kendi adına bir randevu açar; başkasının verisine veya başkasının dolu slotuna erişemez).
- İptal: `status=cancelled` + ilgili `slotLocks` silme, tek `update()`. Silme yetkisi: randevunun müşterisi, owner veya o çalışan.
- Erteleme: eski kilitleri silip yeni kilitleri yazan **tek** `update()`; yeni yer doluysa tamamı başarısız, eski randevu bozulmaz.
- İptal/erteleme süresi (`cancelWindowHours`): müşteri için kurallarda `now` ile; owner için sınırsız.

## 4. Kimlik doğrulama ve güvenlik kuralları

**Auth:** E-posta/şifre, e-posta doğrulaması zorunlu (kurallar `auth.token.email_verified === true` ister: işletme kaydı ve randevu oluşturma). Roller custom claim değil, DB düğümüdür. **App Check** (reCAPTCHA) önerilir: RTDB'de hız sınırı yok, bot kaydı/randevu spam'ine karşı tek ücretsiz savunma.

**Kural şablonu (özet):**
```
.read/.write kökte false (varsayılan ret)

function-benzeri koşullar (kurallarda yok → metin olarak tekrarlanır, testle korunur):
  isAdmin   : root.child('platformAdmins/'+auth.uid).val()===true
  isOwner   : root.child('businessMembers/'+$bid+'/'+auth.uid+'/role').val()==='owner'
  isStaff   : …/role==='staff'  &&  …/staffId===$staffId
  approved  : root.child('businessStatus/'+$bid).val()==='approved'
```
Başlıca kurallar:
1. **businesses/$bid/profile**: yaz → `isOwner || isAdmin`; işletme *ilk* oluşturulurken (`!data.exists()`) `ownerUid===auth.uid` ve `businessStatus` henüz yok/`pending`. Okuma → `approved || isOwner || isAdmin`.
2. **businessStatus/$bid**: yaz → yalnızca `isAdmin` (ilk kayıtta owner'ın yalnızca `"pending"` yazması hariç, `!data.exists()` ile). Owner kendini onaylayamaz.
3. **businessMembers/$bid/$uid**: owner yazar; işletmenin ilk kaydında oluşturan kişi kendisini `owner` yazabilir (yalnızca `profile.ownerUid` ile eşleşirse). Çalışan kendi satırını değiştiremez.
4. **services/staff/hours/timeOff/settings**: okuma `approved || isOwner`; yazma `isOwner` (hours/timeOff için `isStaff` kendi `staffId`'si ve yetki açıksa).
5. **appointments/$bid/$staffId/$apptId**: okuma `isOwner` (bid düzeyi) veya `isStaff` (staff düzeyi) veya `customerUid===auth.uid`. Oluşturma: giriş+e-posta doğrulı, `customerUid===auth.uid`, `approved`, hizmet aktif ve o çalışana atanmış, `price/durationMin` hizmet kaydıyla eşit, `status==='booked'`, hücre kilitleri (§3). Güncelleme: müşteri yalnızca `status` booked→cancelled ve ertelemede `date/start/cells`; owner/staff durum ve not.
6. **customerAppointments/$uid**: okuma yalnızca `$uid===auth.uid`; yazma randevu oluşturmayla aynı `update()` içinde, alanlar `appointments` kaydıyla tutarlı olmak zorunda (`root` ile karşılaştırma).
7. **slotLocks**: herkese okuma (yalnızca `apptId` değeri; PII yok); `approved` şartı; create-only, silme yetkisi yukarıdaki gibi.
8. **users/$uid, userBusinesses/$uid**: yalnızca `$uid===auth.uid` (userBusinesses'ı yalnızca owner eklemesi için kuralla ayrıca bağlayın: işletme kaydında owner kendi satırını, owner çalışan eklerken çalışanın satırını yazar).
9. **directory**: okuma herkes; yazma `isAdmin` veya `isOwner && approved` (alan doğrulamalı).
10. Her yerde `.validate` ile tip/uzunluk/regex, bilinmeyen alanlara `$other: {.validate:false}`; askıya alınan işletmede yeni randevu ve herkese açık okuma kapanır.

**Veri izolasyonu garantisi:** (a) tüm yetki `$bid`'e bağlı üyelikten gelir, başka bir `bid` yolunu okumak için o `bid` altında üye olmak gerekir; (b) üyelik yalnızca o işletmenin owner'ı veya (ilk kayıtta) oluşturan tarafından yazılır; (c) listeleme sızıntısını önlemek için hiçbir üst düğümde (`businesses`, `appointments`, `businessMembers`) geniş `.read` verilmez – okuma her zaman `$bid` düzeyinde ve çocuk adı bilinerek yapılır (arama `directory` üzerinden).

## 5. Kuralların davranış testleriyle doğrulanması

- Araç: Firebase **Emulator Suite (Database + Auth)** + `@firebase/rules-unit-testing` + Node'un yerleşik `node:test` (Java 21 ve firebase-tools 15 makinede mevcut; emulator JAR'ı ilk çalıştırmada indirilir → onayınızla).
- Test dizini: `tests/rules/`; `npm test` → emulator başlatır, tüm testleri çalıştırır. Hiçbir test canlı projeye bağlanmaz.
- Zorunlu test matrisi (her rol × her düğüm × oku/yaz/sil, olumlu ve olumsuz):
  - **İzolasyon:** İşletme A owner'ı B'nin profil/hizmet/randevu/üyelik/hours verisini okuyamaz ve yazamaz; A çalışanı B'ye erişemez; A owner'ı B'ye kendini üye yapamaz; müşteri başka müşterinin `customerAppointments`'ını okuyamaz; ziyaretçi hiçbir PII okuyamaz; üst düğüm (`appointments/`, `businesses/`) listeleme denemesi reddedilir.
  - **Yetki yükseltme:** owner kendini `approved` yapamaz; çalışan kendi rolünü/`staffId`'sini değiştiremez; müşteri `platformAdmins`'e yazamaz; `ownerUid` sonradan değiştirilemez.
  - **Çakışma:** aynı hücreye ikinci randevu reddedilir; 3 hücrelik hizmette orta hücre doluysa reddedilir; `cellCount` düşürülmüş sahte randevu reddedilir; fiyat/süre değiştirilmiş randevu reddedilir; iki istemci eşzamanlı → yalnızca biri başarılı.
  - **Yaşam döngüsü:** iptal kilitleri serbest bırakır; erteleme atomik (yeni yer doluysa eski randevu aynen kalır); iptal süresi dışında müşteri iptali reddedilir; askıya alınmış/onaysız işletmede randevu reddedilir.
  - **Doğrulama:** fazla alan, uzun ad, geçersiz telefon, geçmiş tarih, e-posta doğrulanmamış kullanıcı.
- Her kural değişikliği öncesi başarısız test (red), sonra kural (green) sırası izlenir.

## 6. Mevcut sistemden geçiş

1. **Canlıya dokunmadan:** yeni sistem staging projesinde/emülatörde geliştirilir. Canlı site (eski kod + eski kurallar) olduğu gibi çalışır.
2. Canlı geçişten önce RTDB tam dışa aktarma (Console → Export JSON) alınır ve saklanır; canlı kurallar yedeklenir.
3. Eski veri: tarihsiz, anlık "günün" randevuları. Fiyat/süre/hizmet bilgisi yok → **taşınacak kalıcı kayıt yok**; yalnızca işletme yapısı taşınır:
   - Mevcut örnek işletme: owner = mevcut yönetici hesabı (yeni Auth kullanıcısı), `businessStatus = approved`, slug örnek bir değer.
   - Çalışanlar Çağlar/Mehmet/A; varsayılan hizmet "Saç Kesimi" (fiyat/süre **sizden alınacak**); saatler 09:00–20:00 her gün (teyit edilecek).
   - Aktif eski randevular varsa müşteriyle teyit edilip elle/betikle bugüne taşınır; aksi halde atılır.
   - Betik (`scripts/migrate-single-to-multi.js`) önce emülatörde, yedek JSON üzerinde denenir.
4. Yayın: yeni kurallar ve yeni site **aynı anda** deploy edilir (kural uyumsuzluğu eski siteyi bozar). Eski `slots/randevular` düğümleri doğrulamadan sonra silinir. Geri dönüş: eski sürüm Hosting'de "rollback" ile, eski kurallar yedekten.
5. Eski müşteri bağlantıları: `/berberler.html` → yeni işletme sayfasına yönlendirme (firebase.json redirect).

## 7. Sayfa ve panel yapısı

Hash tabanlı küçük bir router + native ES modülleri (derleme yok, yeni framework yok). Tüm sayfalar mobil öncelikli, beyaz/minimal.

| Alan | Sayfa |
|---|---|
| Herkese açık | `index.html` (tanıtım + işletme arama/şehir/kategori), `business.html#/{slug}` (profil, hizmetler, ekip, fiyat, çalışma saatleri) |
| Müşteri | `login.html`, `register.html`, `book.html#/{slug}` (hizmet → çalışan → tarih/saat → onay), `my-appointments.html` (yaklaşan/geçmiş, iptal, ertele), `account.html` |
| İşletme | `business-register.html` (başvuru, "onay bekliyor" durumu), `dashboard.html` bölümleri: Özet, Takvim/Randevular, Çalışanlar, Hizmetler & Fiyat, Çalışma Saatleri/İzin, İşletme Profili, Ayarlar |
| Çalışan | `staff.html`: kendi takvimi, kendi saatleri/izinleri |
| Platform | `platform.html`: başvurular (onayla/reddet), işletme listesi (askıya al), basit istatistik |

Kod dizini: `public/js/{firebase.js, auth.js, router.js, db/*.js (veri erişim katmanı), views/*.js, ui.js(el helper)}`, `public/css/{base,components}.css`.

## 8. Aşamalar (her biri küçük, test edilebilir, bağımsız birleştirilebilir)

| # | Aşama | Çıktı | Doğrulama |
|---|---|---|---|
| 0 | Hazırlık | `package.json` (yalnızca dev: `firebase-tools`, `@firebase/rules-unit-testing`), emulator ayarı, `tests/rules` iskeleti, staging projesi, `.firebaserc` alias | `npm test` boş testle çalışır; hiçbir şey deploy edilmez |
| 1 | Kimlik + roller + işletme kaydı kuralları | `users`, `platformAdmins`, `businesses/profile`, `businessStatus`, `businessMembers`, `slugs`, `directory` kuralları | İzolasyon ve yetki yükseltme testleri (§5) yeşil |
| 2 | Kayıt/giriş arayüzü | Müşteri ve işletme kaydı, e-posta doğrulama, oturum/rol yönlendirmesi, router, yeni beyaz tasarım temeli | Emülatörde manuel + kural testleri |
| 3 | Platform yöneticisi paneli | Başvuru onay/ret/askı | Test: owner kendini onaylayamaz; askıda işletme gizlenir |
| 4 | Çalışan + hizmet + fiyat/süre yönetimi | `staff`, `services`, kurallar, owner paneli | Başka işletme yazma/okuma testleri |
| 5 | Çalışma saatleri + izin + müsaitlik hesabı | `hours`, `timeOff`, saf (test edilebilir) `availability.js` fonksiyonu | Birim testleri (`node:test`): süre/hücre/izin/geçmiş |
| 6 | Randevu oluşturma (kilit mekanizması) | `slotLocks`, `appointments`, `customerAppointments` kuralları + rezervasyon akışı | Çakışma/eşzamanlılık testleri (§5) |
| 7 | Müşteri takip, iptal, erteleme | `my-appointments.html`, atomik iptal/erteleme | İptal penceresi ve atomiklik testleri |
| 8 | İşletme/çalışan randevu yönetimi | Takvim görünümü, çalışan paneli | Çalışan kapsamı testleri |
| 9 | Sertleştirme | App Check, CSP/güvenlik başlıkları (`firebase.json`), erişilebilirlik, mobil test, KVKK metni (müşteri adı/telefonu işleme, silme talebi) | Güvenlik gözden geçirme, tam test seti |
| 10 | Geçiş | Migrasyon betiği (emülatörde prova), staging'de uçtan uca deneme, eşzamanlı deploy planı | Sizin onayınızla; canlı bundan önce asla değişmez |

Her aşama sonunda: testler yeşil, kısa rapor, sizin onayınız; bir sonraki aşamaya onaysız geçilmez.

## 9. Mevcut koddan korunacaklar / yeniden yazılacaklar

**Korunur:** hosting yapısı (`public/`, `404.html`), `firebase.json` iskeleti, `.gitignore`/`*.example` config yaklaşımı (`firebase-config.js` gitignored), güvenli DOM üretimi (`el()` yardımcısı, `textContent`), atomik çok yollu `update()` fikri, listener temizleme (`.off()`), responsive CSS yaklaşımı (grid + medya sorguları) ve README/yedek disiplini.

**Yeniden yazılır:** `database.rules.json` (tamamen), veri modeli ve tüm veri erişimi, `script.js`/`admin.js` (sabit berber/saat yok; modüler), `admin.html` (tek yönetici girişi yerine rol tabanlı paneller), `style.css` (koyu/altın tema → beyaz minimal tasarım sistemi; renk/tipografi/spacing değişkenleri), `index.html`/`berberler.html` (sabit içerik → dinamik işletme arama/profil).

**Atılır:** gömülü berber adları, `slots/randevular` düğümleri, tarihsiz tek-gün modeli.

## 10. Riskler

- RTDB kurallarıyla saat aritmetiği/politika kısıtları sınırlı: tam sunucu tarafı garanti için ileride Cloud Functions gerekebilir (§3). İzolasyon ve çakışma garantileri bundan etkilenmez, testle kanıtlanacaktır.
- Spam/bot: App Check olmadan hesap/kayıt spam'i mümkün (§4).
- KVKK: müşteri adı/telefonu kişisel veridir; saklama süresi, aydınlatma metni ve silme akışı Aşama 9'da ele alınır.
- Arama/filtre ölçeği: `directory` tek düğüm; yüzlerce işletmeden sonra sayfalama/indeks gerekir (şimdilik yeterli).

## 11. İlk geliştirme aşamasında başlanacak dosyalar (Aşama 0 → 1)

1. `package.json` (yalnızca devDependencies, `npm test` betiği)
2. `firebase.json` (emulator: auth + database + hosting portları; `database.rules.json` yolu)
3. `.firebaserc.example` (staging/prod alias açıklaması)
4. `tests/rules/helpers.js` (emulator ortamı, rol kullanıcıları oluşturan yardımcılar: admin, ownerA, ownerB, staffA, müşteri1/2)
5. `tests/rules/isolation.test.js` — **ilk yazılacak test**: A/B işletme izolasyonu (önce kırmızı)
6. `database.rules.json` — Aşama 1 kuralları (testleri yeşile çeviren)
7. `docs/DATA_MODEL.md` (bu planın §3'ünün kesin şeması; testlerin tek kaynağı)

---
## İlerleme (güncel)

| Aşama | Durum |
|---|---|
| 0 Hazırlık (npm, emulator, test iskeleti) | ✅ |
| 1 Kimlik/rol/işletme kaydı kuralları | ✅ 23 davranış testi |
| 2 Kayıt/giriş arayüzü, router, beyaz tasarım | ✅ emulator'de uçtan uca denendi |
| 3 Platform yönetici paneli | ✅ |
| 4 Çalışan + hizmet + fiyat/süre yönetimi | ✅ (toplam 40 davranış testi) |
| 5 Çalışma saatleri, izin, mola, müsaitlik motoru | ✅ (toplam 72 test: 56 kural + 16 birim) |
| 6 Çakışmasız randevu oluşturma, müşteri takibi, işletme randevu yönetimi | ✅ (108 test) |
| 7 Müşteri iptal/erteleme, işletme yönetimi | ✅ (138 test) |
| 8 Çalışan paneli, davet/eşleştirme, takvim görünümleri | ✅ (167 test) |
| 9 Güvenlik sertleştirme (App Check hazırlığı, kota/kötüye kullanım, denetim testleri) | ✅ (228 test) |
| 10 Son kalite kontrolü, yayın hazırlığı | ✅ (234 test) |
| 11 Kullanıcı deneyimi ve görsel yenileme: rol bazlı menü, adım adım randevu sihirbazı, işletme başlangıç listesi, sade çalışma saatleri, Randevularım, güvenli iptal onayı, metin tutarlılığı, mor/lila tasarım sistemi (ikonlar satır içi SVG, harici font/görsel yok) | ✅ (288 test; kurallar ve veri modeli değişmedi) |
| 12 Güvenlik denetimi düzeltmeleri, 1. tur: yönetici en az yetki, çalışan (30) / hizmet (50) üst sınırı, ayna tutarlılığı | ✅ (327 test: 290 mevcut + 37 yeni) |

**Uygulamada plandan farklar / öğrenilenler**
- Sayfalar tek `index.html` + hash router (SPA); çok sayfalı yapı yerine daha az tekrar.
- RTDB kurallarında `root` yazmadan ÖNCEKİ durumu verir; aynı atomik güncellemedeki kardeş yolları doğrulamak için `newData.parent()` kullanılır. Yetki (rol) kontrolleri bilerek `root` (önceki durum) ile yapılır: aynı güncellemede kendine rol verilemez.
- Emulator kuralları yalnızca `demo-randevu` ad alanına uygular; istemci yerelde bu ad alanına zorlanır.

**Ücretsiz katman (Spark) notları**
- Realtime Database: 1 GB depolama, 10 GB/ay indirme, **100 eşzamanlı bağlantı**. Bu nedenle ana sayfa/liste ekranları tek seferlik okuma (`get`) kullanır; kalıcı dinleyiciler yalnızca randevu saat ızgarasında açılacak.
- Hosting: 10 GB depolama, ~360 MB/gün aktarım (site küçük; sorun değil). Auth e-posta/şifre ve doğrulama e-postaları ücretsiz.
- E-posta/SMS bildirimleri, otomatik temizlik ve zamanlanmış işler ücretsiz katmanda yapılamaz (Functions gerektirir) → kapsam dışı.

### Aşama 6 – randevu motoru (uygulanan tasarım)
- Tek atomik `update()`: `appointments/{bid}/{staffId}/{apptId}` + `customerAppointments/{uid}/{apptId}` + hizmetin gerektirdiği her zaman hücresi için `slotLocks/{bid}/{staffId}/{date}/{HHMM} = apptId`. Kilitler yalnızca **oluşturulabilir**; biri doluysa tüm yazma reddedilir (eşzamanlı rezervasyonda tek kazanan).
- Kurallar sunucu tarafında ayrıca doğrular: onaylı işletme, aktif hizmet/çalışan, atama, fiyat/süre/ad anlık görüntüsü, hücre sayısı = ceil(süre/aralık) (en çok 16), çalışma saati, mola, izin, geçmiş zaman ve rezervasyon ufku.
- Kuralların hesaplayamadığı şeyler için herkese açık, yalnızca yönetici tarafından yazılan referans tabloları: `grid/{HHMM}` (dakika + etiket) ve `calendar/{YYYYMMDD}` (hafta günü + gün numarası). Eksikse rezervasyon reddedilir (güvenli taraf). Platform panelinden "Takvimi hazırla" ile (yılda bir) yazılır.
- İzin blokları artık gün başına en çok 4 sabit anahtar (`t0..t3`): kurallar rastgele anahtarları tarayamaz.
- Saat dilimi `Europe/Istanbul` (UTC+3) olarak sabit.
- İptal: yalnızca işletme sahibi/ilgili çalışan (durum `cancelled` + kilitlerin silinmesi + ayna güncellemesi tek atomik güncellemede). Müşteri iptali/erteleme Aşama 7. Veri modeli hazır: `status`, `updatedAt`, `cancelledBy`, `cells`.

### Aşama 7 – iptal ve erteleme (uygulanan tasarım)
- **İptal** (müşteri veya işletme): tek atomik güncelleme = randevu `status: cancelled` + `cancelledBy` + müşteri aynası + **tüm hücre kilitlerinin silinmesi**. Kurallar kilitlerden biri bile kalıyorsa iptali reddeder.
- **Erteleme**: tek atomik güncelleme = yeni tarih/saat/hücreler + yeni kilitler (yalnızca oluşturulabilir) + eski kilitlerin silinmesi + ayna. Yeni hücre doluysa tüm yazma reddedilir; eski randevu ve kilitleri hiç değişmez. Kurallar yeni zamanı tekrar tam doğrular (çalışma saati, mola, izin, geçmiş, ufuk, aktif çalışan/hizmet, onaylı işletme) ve fiyat/hizmet/müşteri alanlarının değişmemesini şart koşar.
- **Yetki**: işletme sahibi ve ilgili çalışan her zaman; müşteri yalnızca kendi randevusunu ve yalnızca `settings/cancelWindowHours` (varsayılan 0) süresi dolmadan; müşteri en çok 3 kez erteleyebilir (`rescheduleCount`). Başka müşteri, başka işletme ve ziyaretçi hiçbir şey yapamaz.
- Kilit silme yalnızca randevunun müşterisi/işletmesi tarafından, randevu iptal edildiğinde veya o hücreyi artık listelemediğinde yapılabilir.
- Randevu aralığı (`slotMinutes`) yalnızca aktif randevu yokken değiştirilebilir (arayüz kontrolü).

### Aşama 8 – çalışan paneli ve takvim (uygulanan tasarım)
- **Eşleştirme (davet):** `staffInvites/{bid}/{staffId} = {email, createdAt, expiresAt}` (en çok 7 gün). Yalnızca **doğrulanmış e-postası** davet edilen adresle (büyük/küçük harf duyarsız) eşleşen hesap kabul edebilir. Kabul = tek atomik güncelleme: `staffAccounts/{bid}/{staffId}` + `businessMembers` (düz `staff` satırı, `canEditHours` yok) + `userBusinesses` + davetin silinmesi. Eşleşmiş kayıt yeniden talep edilemez; davet tek kullanımlık; askıya alınmış işletmede kabul edilemez. Sahip doğrudan `uid` yazamaz; yalnızca davet eder, iptal eder veya bağlantıyı kaldırır (erişim anında biter).
- **Gizlilik:** çalışan hesap kimliği artık herkese açık `staff` kaydında değil, özel `staffAccounts` düğümünde (yalnızca sahip, yönetici ve ilgili çalışan okur). Davetler yalnızca sahip ve davet edilen hesap tarafından okunur.
- **Çalışan kapsamı:** yalnızca `appointments/{bid}/{kendiStaffId}` okunur; tarih aralığı sorguları da dahil diğer çalışanların düğümleri, müşteri kayıtları, ayarlar, fiyatlar, hizmetler, üyelikler, platform alanları reddedilir. Kendi saat/izinlerini yalnızca sahip `canEditHours` verdiyse düzenler.
- **Arayüz:** `#/join/:bid/:sid` davet sayfası; çalışan paneli (Takvimim, yetkisi varsa Çalışma Saatlerim); sahip için Gün/Hafta/Ay takvimi (çalışan filtreli), çalışan için aynısı yalnızca kendi randevularıyla. Durum renkleri: aktif (mavi), tamamlandı (yeşil), iptal (kırmızı, üstü çizili). Mobilde hafta görünümü tek sütun, ay görünümü sayaç rozetleri.
- **Ücretsiz katman:** takvim, görünen aralık için çalışan başına tek indeksli aralık sorgusu (`orderByChild('date')`) kullanır; dinleyici yok, tek seferlik `get()`. E-posta gönderilmez (Cloud Functions yok): davet bağlantısını sahip çalışana kendisi iletir.

### Aşama 9 – güvenlik sertleştirme
Ayrıntılar ve açık riskler: [SECURITY.md](SECURITY.md). Özet: aktif randevu sınırı (`customerHolds`, işletme başına 3), işletme kaydı kotası (`businessQuota`, kullanıcı başına 3),
sunucu saati ±10 dk `createdAt` kontrolü, değişmez `holdKey`, App Check (isteğe bağlı, varsayılan kapalı), istemci tarafı deneme sınırlayıcı, sızıntı tarayıcı testi, yetki yükseltme matrisi, rastgele eşzamanlı işlem testleri.

### Aşama 12 – güvenlik denetimi düzeltmeleri (1. tur)
Ayrıntı ve kalan riskler: [SECURITY.md](SECURITY.md) §7.
- **Yönetici en az yetki:** `staffAccounts`, `businessMembers`, `userBusinesses`, `slugs` için yönetici yazması yalnızca silme (`null`). Yönetici kendini bir çalışanla eşleştirip müşteri randevularını okuyamaz; onay/askı, dizin, kota serbest bırakma ve referans tabloları aynen çalışır.
- **Katalog sınırları:** işletme başına en çok **30 çalışan** (kalıcı, çalışanlar silinmez) ve **50 hizmet** (silinen hizmetin kimliği yeniden kullanılır). Kurallar çocuk sayamadığı için *yeni* kayıtlar sabit bir anahtar kümesini kullanır (`s1..s30`, `v1..v50`). Sayılar tek yerde: `public/js/limits.js` (`rules/build.js` bunu içe aktarır; değiştirince `node rules/build.js` ve testler). Eski `push()` kimlikli kayıtlar çalışmaya devam eder (düzenleme, gizleme, hizmet silme); yalnızca yeni kayıt açma sınırlıdır. Sahip ekranı sıradaki boş kimliği seçer ve sınır dolunca ekleme formunu gizleyip açıklama gösterir.
- **Ayna tutarlılığı:** erteleme ve kapatma (iptal/tamamlama), müşteri aynasını (`customerAppointments`: tarih, saat, durum) **aynı güncellemede** randevuyla birlikte değiştirmek zorundadır; böylece bayat ayna ile "bitmiş" görünen aktif randevunun yuvasını devralıp 3'ten fazla aktif randevu almak mümkün değildir.
- **Testler:** `tests/rules/phase11-*.test.js` (saldırı + regresyon) ve `tests/unit/limits.test.js`. `phase9-hardening` yetki matrisinde üç satır bilinçli olarak sıkılaştırıldı (yönetici artık `slugs`, `userBusinesses`, `staffAccounts` yazamaz).

### Aşama 13 – güvenlik denetimi (2. tur)
Ayrıntı ve kalan riskler: [SECURITY.md](SECURITY.md) §8–§12. Yalnızca yerel Emulator ve yerel tarayıcıda doğrulandı; canlı Firebase'e dokunulmadı.
- **CSP ve tarayıcı başlıkları:** `firebase.json` her sayfaya katı bir Content-Security-Policy (satır içi betik/stil yok, `unsafe-eval` yok, yalnızca `www.gstatic.com`/`apis.google.com` betikleri, Firebase uç noktalarına bağlantı, `frame-ancestors 'none'`) ile `Permissions-Policy`, COOP/CORP ve HSTS ekler. Açılış koruması `public/boot-guard.js` dosyasına taşındı, `el()` satır içi stili CSSOM ile yazar. Gerçek tarayıcıda tüm roller ve sayfalar CSP ihlali olmadan çalıştı; enjekte edilen betik/olay/eval/yabancı kaynak denemeleri engellendi. SRI uygulanmadı (CDN dosyalarının gerçek özeti gerekir; bkz. SECURITY.md §9).
- **Serbest metin denetimi:** ad, adres, açıklama, hizmet/çalışan adı, izin notu ve randevudaki müşteri adı kurallarda `<`, `>`, denetim karakterleri ve `://` içeremez (`line()`/`text()`); istemci aynı kuralı `public/js/text.js` ile Türkçe mesajla uygular.
- **Onaylı profil dondurma:** `businesses/{id}/profile` yalnızca *beklemedeki* işletmede sahibi, sonrasında yalnızca platform yöneticisi tarafından değiştirilebilir (onaylı içeriği sonradan değiştirip kandırma riski). Uygulamada profil düzenleme ekranı olmadığından akış değişmedi; yönetici düzenleme ekranı yapılmadı.
- **Müşteri verisi silme/dışa aktarma (KVKK/GDPR tarzı):** "Hesabım" sayfasında JSON indirme ve şifre ile doğrulanan hesap silme. Yaklaşan randevular önce iptal edilir; tüm randevular **anonimleştirilir** (ad "Silinen müşteri", telefon "0000000", hesap bağı `deleted-customer`), müşterinin kendi kopyaları ve hesabı silinir. İşletme geçmişi (saat, hizmet, fiyat) bozulmaz. Hukuki kararlar (saklama süresi, aydınlatma metni, VERBİS vb.) işletmeciye aittir; garanti verilmez.
- **Bağımlılıklar:** yayına giden sitede npm bağımlılığı yok. Geliştirme aracındaki `undici` ve `@grpc/grpc-js` önerileri, majör sürüm yükseltmeden `overrides` ile yamalı sürümlere sabitlendi (`npm audit` = 0).
- **App Check:** yalnızca analiz ve açma planı yazıldı (SECURITY.md §10); açılmadı.
- **Testler:** `phase11-input-hygiene`, `phase11-erasure`, `tests/unit/{csp,text,privacy,dependencies}.test.js`; `phase9-hardening` matrisinde "onaylı işletmeyi yeniden adlandırma" satırı bilinçli olarak yalnızca yöneticiye daraltıldı.
