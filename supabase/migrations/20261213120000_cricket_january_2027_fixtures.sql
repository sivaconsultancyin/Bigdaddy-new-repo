-- Published January 2027 cricket fixtures. Times are stored with their source timezone.
CREATE TABLE IF NOT EXISTS public.cricket_fixtures (
  fixture_key TEXT PRIMARY KEY,
  tournament TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('INTERNATIONAL','WOMENS','DOMESTIC','LEAGUE','ICC')),
  format TEXT NOT NULL CHECK (format IN ('TEST','ODI','T20I','T20','FIRST_CLASS','LIST_A')),
  team_a TEXT NOT NULL,
  team_b TEXT NOT NULL,
  match_date DATE NOT NULL,
  end_date DATE,
  start_time TIME,
  time_zone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  venue TEXT NOT NULL DEFAULT 'To be confirmed',
  source_name TEXT NOT NULL,
  source_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED','LIVE','COMPLETED','CANCELLED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cricket_fixtures_date ON public.cricket_fixtures(match_date, start_time);
CREATE INDEX IF NOT EXISTS idx_cricket_fixtures_category_date ON public.cricket_fixtures(category, match_date);
ALTER TABLE public.cricket_fixtures ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON public.cricket_fixtures FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cricket_fixtures TO service_role;

INSERT INTO public.cricket_fixtures
(fixture_key,tournament,category,format,team_a,team_b,match_date,end_date,start_time,time_zone,venue,source_name,source_url)
VALUES
-- International fixtures: dates and IST times from the published January schedule.
('intl-sa-eng-test-20270103','England tour of South Africa','INTERNATIONAL','TEST','South Africa','England','2027-01-03','2027-01-07','14:00','Asia/Kolkata','Newlands, Cape Town','Hindustan Times','https://www.hindustantimes.com/cricket/schedule'),
('intl-ind-zim-odi-20270103','Zimbabwe tour of India','INTERNATIONAL','ODI','India','Zimbabwe','2027-01-03',NULL,'14:00','Asia/Kolkata','Eden Gardens, Kolkata','ICC / BCCI','https://www.icc-cricket.com/news/india-announce-schedule-for-blockbuster-home-season'),
('intl-aus-nz-test-20270104','New Zealand tour of Australia','INTERNATIONAL','TEST','Australia','New Zealand','2027-01-04','2027-01-08','05:00','Asia/Kolkata','Sydney Cricket Ground, Sydney','ICC','https://www.icc-cricket.com/tournaments/world-test-championship/matches'),
('intl-ind-zim-odi-20270106','Zimbabwe tour of India','INTERNATIONAL','ODI','India','Zimbabwe','2027-01-06',NULL,'14:00','Asia/Kolkata','Rajiv Gandhi International Stadium, Hyderabad','ICC / BCCI','https://www.icc-cricket.com/news/india-announce-schedule-for-blockbuster-home-season'),
('intl-ind-zim-odi-20270109','Zimbabwe tour of India','INTERNATIONAL','ODI','India','Zimbabwe','2027-01-09',NULL,'14:00','Asia/Kolkata','Wankhede Stadium, Mumbai','ICC / BCCI','https://www.icc-cricket.com/news/india-announce-schedule-for-blockbuster-home-season'),
('intl-sa-eng-odi-20270110','England tour of South Africa','INTERNATIONAL','ODI','South Africa','England','2027-01-10',NULL,'13:30','Asia/Kolkata','Boland Park, Paarl','Hindustan Times','https://www.hindustantimes.com/cricket/schedule'),
('intl-sa-eng-odi-20270113','England tour of South Africa','INTERNATIONAL','ODI','South Africa','England','2027-01-13',NULL,'17:00','Asia/Kolkata','Mangaung Oval, Bloemfontein','Hindustan Times','https://www.hindustantimes.com/cricket/schedule'),
('intl-sa-eng-odi-20270115','England tour of South Africa','INTERNATIONAL','ODI','South Africa','England','2027-01-15',NULL,'13:30','Asia/Kolkata','Mangaung Oval, Bloemfontein','Hindustan Times','https://www.hindustantimes.com/cricket/schedule'),
('intl-nz-sl-odi-20270116','Sri Lanka tour of New Zealand','INTERNATIONAL','ODI','New Zealand','Sri Lanka','2027-01-16',NULL,'03:30','Asia/Kolkata','McLean Park, Napier','Hindustan Times','https://www.hindustantimes.com/cricket/schedule'),
('intl-nz-sl-odi-20270119','Sri Lanka tour of New Zealand','INTERNATIONAL','ODI','New Zealand','Sri Lanka','2027-01-19',NULL,'03:30','Asia/Kolkata','Basin Reserve, Wellington','Hindustan Times','https://www.hindustantimes.com/cricket/schedule'),
('intl-pak-ire-odi-20270120','Ireland tour of Pakistan','INTERNATIONAL','ODI','Pakistan','Ireland','2027-01-20',NULL,'10:30','Asia/Kolkata','Gaddafi Stadium, Lahore','Hindustan Times','https://www.hindustantimes.com/cricket/schedule'),
('intl-ind-aus-test-20270121','Australia tour of India','INTERNATIONAL','TEST','India','Australia','2027-01-21','2027-01-25','09:30','Asia/Kolkata','Vidarbha Cricket Association Stadium, Nagpur','ICC / BCCI','https://www.icc-cricket.com/news/india-announce-schedule-for-blockbuster-home-season'),
('intl-nz-sl-odi-20270122','Sri Lanka tour of New Zealand','INTERNATIONAL','ODI','New Zealand','Sri Lanka','2027-01-22',NULL,'03:30','Asia/Kolkata','University of Otago Oval, Dunedin','Hindustan Times','https://www.hindustantimes.com/cricket/schedule'),
('intl-pak-ire-odi-20270122','Ireland tour of Pakistan','INTERNATIONAL','ODI','Pakistan','Ireland','2027-01-22',NULL,'10:30','Asia/Kolkata','Gaddafi Stadium, Lahore','Hindustan Times','https://www.hindustantimes.com/cricket/schedule'),
('intl-pak-ire-odi-20270124','Ireland tour of Pakistan','INTERNATIONAL','ODI','Pakistan','Ireland','2027-01-24',NULL,'10:30','Asia/Kolkata','Gaddafi Stadium, Lahore','Hindustan Times','https://www.hindustantimes.com/cricket/schedule'),
('intl-nz-sl-t20i-20270126','Sri Lanka tour of New Zealand','INTERNATIONAL','T20I','New Zealand','Sri Lanka','2027-01-26',NULL,'10:30','Asia/Kolkata','Hagley Oval, Christchurch','Hindustan Times','https://www.hindustantimes.com/cricket/schedule'),
('intl-nz-sl-t20i-20270129','Sri Lanka tour of New Zealand','INTERNATIONAL','T20I','New Zealand','Sri Lanka','2027-01-29',NULL,'08:30','Asia/Kolkata','Saxton Oval, Nelson','Hindustan Times','https://www.hindustantimes.com/cricket/schedule'),
('intl-ind-aus-test-20270129','Australia tour of India','INTERNATIONAL','TEST','India','Australia','2027-01-29','2027-02-02','09:30','Asia/Kolkata','M. A. Chidambaram Stadium, Chennai','ICC / BCCI','https://www.icc-cricket.com/news/india-announce-schedule-for-blockbuster-home-season'),
('intl-nz-sl-t20i-20270131','Sri Lanka tour of New Zealand','INTERNATIONAL','T20I','New Zealand','Sri Lanka','2027-01-31',NULL,'05:30','Asia/Kolkata','Saxton Oval, Nelson','Hindustan Times','https://www.hindustantimes.com/cricket/schedule'),

-- WPL fixtures from the official 2027 season schedule (IST).
('wpl-2027-01-14-01','Women''s Premier League 2027','WOMENS','T20','Royal Challengers Bengaluru','Mumbai Indians','2027-01-14',NULL,'19:30','Asia/Kolkata','Vadodara','WPL Official','https://www.wplt20.com/cms/files/vnnp2s7xqnss/hirRCGHhg7hoLrEfALEkB/48a8af05402475e8a3aae829c74f5445/TATA_WPL_Schedule_2027_1.pdf'),
('wpl-2027-01-15-02','Women''s Premier League 2027','WOMENS','T20','Gujarat Giants','UP Warriorz','2027-01-15',NULL,'19:30','Asia/Kolkata','Vadodara','WPL Official','https://www.wplt20.com/cms/files/vnnp2s7xqnss/hirRCGHhg7hoLrEfALEkB/48a8af05402475e8a3aae829c74f5445/TATA_WPL_Schedule_2027_1.pdf'),
('wpl-2027-01-16-03','Women''s Premier League 2027','WOMENS','T20','Delhi Capitals','Royal Challengers Bengaluru','2027-01-16',NULL,'19:30','Asia/Kolkata','Vadodara','WPL Official','https://www.wplt20.com/cms/files/vnnp2s7xqnss/hirRCGHhg7hoLrEfALEkB/48a8af05402475e8a3aae829c74f5445/TATA_WPL_Schedule_2027_1.pdf'),
('wpl-2027-01-17-04','Women''s Premier League 2027','WOMENS','T20','UP Warriorz','Mumbai Indians','2027-01-17',NULL,'19:30','Asia/Kolkata','Vadodara','WPL Official','https://www.wplt20.com/cms/files/vnnp2s7xqnss/hirRCGHhg7hoLrEfALEkB/48a8af05402475e8a3aae829c74f5445/TATA_WPL_Schedule_2027_1.pdf'),
('wpl-2027-01-18-05','Women''s Premier League 2027','WOMENS','T20','Gujarat Giants','Delhi Capitals','2027-01-18',NULL,'19:30','Asia/Kolkata','Vadodara','WPL Official','https://www.wplt20.com/cms/files/vnnp2s7xqnss/hirRCGHhg7hoLrEfALEkB/48a8af05402475e8a3aae829c74f5445/TATA_WPL_Schedule_2027_1.pdf'),
('wpl-2027-01-19-06','Women''s Premier League 2027','WOMENS','T20','Royal Challengers Bengaluru','UP Warriorz','2027-01-19',NULL,'19:30','Asia/Kolkata','Vadodara','WPL Official','https://www.wplt20.com/cms/files/vnnp2s7xqnss/hirRCGHhg7hoLrEfALEkB/48a8af05402475e8a3aae829c74f5445/TATA_WPL_Schedule_2027_1.pdf'),
('wpl-2027-01-20-07','Women''s Premier League 2027','WOMENS','T20','Gujarat Giants','Mumbai Indians','2027-01-20',NULL,'19:30','Asia/Kolkata','Vadodara','WPL Official','https://www.wplt20.com/cms/files/vnnp2s7xqnss/hirRCGHhg7hoLrEfALEkB/48a8af05402475e8a3aae829c74f5445/TATA_WPL_Schedule_2027_1.pdf'),
('wpl-2027-01-21-08','Women''s Premier League 2027','WOMENS','T20','UP Warriorz','Delhi Capitals','2027-01-21',NULL,'19:30','Asia/Kolkata','Vadodara','WPL Official','https://www.wplt20.com/cms/files/vnnp2s7xqnss/hirRCGHhg7hoLrEfALEkB/48a8af05402475e8a3aae829c74f5445/TATA_WPL_Schedule_2027_1.pdf'),
('wpl-2027-01-22-09','Women''s Premier League 2027','WOMENS','T20','Gujarat Giants','Royal Challengers Bengaluru','2027-01-22',NULL,'19:30','Asia/Kolkata','Vadodara','WPL Official','https://www.wplt20.com/cms/files/vnnp2s7xqnss/hirRCGHhg7hoLrEfALEkB/48a8af05402475e8a3aae829c74f5445/TATA_WPL_Schedule_2027_1.pdf'),
('wpl-2027-01-23-10','Women''s Premier League 2027','WOMENS','T20','Delhi Capitals','Mumbai Indians','2027-01-23',NULL,'19:30','Asia/Kolkata','Vadodara','WPL Official','https://www.wplt20.com/cms/files/vnnp2s7xqnss/hirRCGHhg7hoLrEfALEkB/48a8af05402475e8a3aae829c74f5445/TATA_WPL_Schedule_2027_1.pdf'),
('wpl-2027-01-24-11','Women''s Premier League 2027','WOMENS','T20','UP Warriorz','Gujarat Giants','2027-01-24',NULL,'19:30','Asia/Kolkata','Vadodara','WPL Official','https://www.wplt20.com/cms/files/vnnp2s7xqnss/hirRCGHhg7hoLrEfALEkB/48a8af05402475e8a3aae829c74f5445/TATA_WPL_Schedule_2027_1.pdf'),
('wpl-2027-01-26-12','Women''s Premier League 2027','WOMENS','T20','Mumbai Indians','Royal Challengers Bengaluru','2027-01-26',NULL,'19:30','Asia/Kolkata','Mumbai Cricket Club of India','WPL Official','https://www.wplt20.com/cms/files/vnnp2s7xqnss/hirRCGHhg7hoLrEfALEkB/48a8af05402475e8a3aae829c74f5445/TATA_WPL_Schedule_2027_1.pdf'),
('wpl-2027-01-27-13','Women''s Premier League 2027','WOMENS','T20','Delhi Capitals','Gujarat Giants','2027-01-27',NULL,'19:30','Asia/Kolkata','Mumbai Cricket Club of India','WPL Official','https://www.wplt20.com/cms/files/vnnp2s7xqnss/hirRCGHhg7hoLrEfALEkB/48a8af05402475e8a3aae829c74f5445/TATA_WPL_Schedule_2027_1.pdf'),
('wpl-2027-01-28-14','Women''s Premier League 2027','WOMENS','T20','Mumbai Indians','UP Warriorz','2027-01-28',NULL,'19:30','Asia/Kolkata','Mumbai Cricket Club of India','WPL Official','https://www.wplt20.com/cms/files/vnnp2s7xqnss/hirRCGHhg7hoLrEfALEkB/48a8af05402475e8a3aae829c74f5445/TATA_WPL_Schedule_2027_1.pdf'),
('wpl-2027-01-29-15','Women''s Premier League 2027','WOMENS','T20','Royal Challengers Bengaluru','Delhi Capitals','2027-01-29',NULL,'19:30','Asia/Kolkata','Mumbai Cricket Club of India','WPL Official','https://www.wplt20.com/cms/files/vnnp2s7xqnss/hirRCGHhg7hoLrEfALEkB/48a8af05402475e8a3aae829c74f5445/TATA_WPL_Schedule_2027_1.pdf'),
('wpl-2027-01-30-16','Women''s Premier League 2027','WOMENS','T20','Mumbai Indians','Gujarat Giants','2027-01-30',NULL,'19:30','Asia/Kolkata','Mumbai Cricket Club of India','WPL Official','https://www.wplt20.com/cms/files/vnnp2s7xqnss/hirRCGHhg7hoLrEfALEkB/48a8af05402475e8a3aae829c74f5445/TATA_WPL_Schedule_2027_1.pdf'),
('wpl-2027-01-31-17','Women''s Premier League 2027','WOMENS','T20','UP Warriorz','Royal Challengers Bengaluru','2027-01-31',NULL,'19:30','Asia/Kolkata','Mumbai Cricket Club of India','WPL Official','https://www.wplt20.com/cms/files/vnnp2s7xqnss/hirRCGHhg7hoLrEfALEkB/48a8af05402475e8a3aae829c74f5445/TATA_WPL_Schedule_2027_1.pdf'),

-- Big Bash League: published January league fixtures and finals; IST times.
('bbl-2027-01-01-19','Big Bash League 2026-27','LEAGUE','T20','Melbourne Renegades','Sydney Sixers','2027-01-01',NULL,'10:30','Asia/Kolkata','Melbourne Cricket Ground, Melbourne','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-01-20','Big Bash League 2026-27','LEAGUE','T20','Brisbane Heat','Hobart Hurricanes','2027-01-01',NULL,'13:45','Asia/Kolkata','The Gabba, Brisbane','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-02-21','Big Bash League 2026-27','LEAGUE','T20','Sydney Thunder','Perth Scorchers','2027-01-02',NULL,'13:45','Asia/Kolkata','Sydney Showground Stadium, Sydney','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-03-22','Big Bash League 2026-27','LEAGUE','T20','Sydney Sixers','Adelaide Strikers','2027-01-03',NULL,'13:45','Asia/Kolkata','Manuka Oval, Canberra','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-04-23','Big Bash League 2026-27','LEAGUE','T20','Melbourne Stars','Melbourne Renegades','2027-01-04',NULL,'12:35','Asia/Kolkata','Melbourne Cricket Ground, Melbourne','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-04-24','Big Bash League 2026-27','LEAGUE','T20','Perth Scorchers','Brisbane Heat','2027-01-04',NULL,'15:45','Asia/Kolkata','Perth Stadium, Perth','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-05-25','Big Bash League 2026-27','LEAGUE','T20','Hobart Hurricanes','Sydney Thunder','2027-01-05',NULL,'13:45','Asia/Kolkata','Bellerive Oval, Hobart','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-06-26','Big Bash League 2026-27','LEAGUE','T20','Adelaide Strikers','Melbourne Renegades','2027-01-06',NULL,'13:45','Asia/Kolkata','Adelaide Oval, Adelaide','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-07-27','Big Bash League 2026-27','LEAGUE','T20','Melbourne Stars','Sydney Sixers','2027-01-07',NULL,'13:45','Asia/Kolkata','Melbourne Cricket Ground, Melbourne','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-08-28','Big Bash League 2026-27','LEAGUE','T20','Brisbane Heat','Perth Scorchers','2027-01-08',NULL,'13:45','Asia/Kolkata','The Gabba, Brisbane','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-09-29','Big Bash League 2026-27','LEAGUE','T20','Hobart Hurricanes','Adelaide Strikers','2027-01-09',NULL,'13:45','Asia/Kolkata','York Park, Launceston','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-10-30','Big Bash League 2026-27','LEAGUE','T20','Sydney Sixers','Perth Scorchers','2027-01-10',NULL,'08:40','Asia/Kolkata','Sydney Cricket Ground, Sydney','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-10-31','Big Bash League 2026-27','LEAGUE','T20','Melbourne Renegades','Brisbane Heat','2027-01-10',NULL,'13:45','Asia/Kolkata','Junction Oval, Melbourne','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-11-32','Big Bash League 2026-27','LEAGUE','T20','Sydney Thunder','Melbourne Stars','2027-01-11',NULL,'13:45','Asia/Kolkata','Manuka Oval, Canberra','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-12-33','Big Bash League 2026-27','LEAGUE','T20','Adelaide Strikers','Hobart Hurricanes','2027-01-12',NULL,'13:45','Asia/Kolkata','Adelaide Oval, Adelaide','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-13-34','Big Bash League 2026-27','LEAGUE','T20','Perth Scorchers','Melbourne Renegades','2027-01-13',NULL,'13:45','Asia/Kolkata','Perth Stadium, Perth','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-14-35','Big Bash League 2026-27','LEAGUE','T20','Melbourne Stars','Hobart Hurricanes','2027-01-14',NULL,'13:45','Asia/Kolkata','Melbourne Cricket Ground, Melbourne','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-15-36','Big Bash League 2026-27','LEAGUE','T20','Sydney Sixers','Sydney Thunder','2027-01-15',NULL,'13:45','Asia/Kolkata','Sydney Cricket Ground, Sydney','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-16-37','Big Bash League 2026-27','LEAGUE','T20','Adelaide Strikers','Perth Scorchers','2027-01-16',NULL,'10:30','Asia/Kolkata','Adelaide Oval, Adelaide','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-16-38','Big Bash League 2026-27','LEAGUE','T20','Melbourne Renegades','Melbourne Stars','2027-01-16',NULL,'13:45','Asia/Kolkata','Melbourne Cricket Ground, Melbourne','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-17-39','Big Bash League 2026-27','LEAGUE','T20','Hobart Hurricanes','Sydney Sixers','2027-01-17',NULL,'08:10','Asia/Kolkata','Bellerive Oval, Hobart','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-17-40','Big Bash League 2026-27','LEAGUE','T20','Brisbane Heat','Sydney Thunder','2027-01-17',NULL,'13:45','Asia/Kolkata','The Gabba, Brisbane','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-19-f1','Big Bash League 2026-27','LEAGUE','T20','Qualifier (1st vs 2nd)','Qualifier (1st vs 2nd)','2027-01-19',NULL,NULL,'Asia/Kolkata','Venue and teams TBC','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-20-f2','Big Bash League 2026-27','LEAGUE','T20','Knockout (3rd vs 4th)','Knockout (3rd vs 4th)','2027-01-20',NULL,NULL,'Asia/Kolkata','Venue and teams TBC','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-23-f3','Big Bash League 2026-27','LEAGUE','T20','Challenger','Challenger','2027-01-23',NULL,NULL,'Asia/Kolkata','Venue and teams TBC','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),
('bbl-2027-01-26-f4','Big Bash League 2026-27','LEAGUE','T20','Finalist 1','Finalist 2','2027-01-26',NULL,NULL,'Asia/Kolkata','Venue and teams TBC','BBL Schedule','https://bbl.today/wp-content/uploads/2026/11/bbl-16-full-schedule-1.pdf'),

-- SA20 fixtures. Start times are the published South Africa local times.
('sa20-2027-01-17-01','SA20 2027','LEAGUE','T20','Sunrisers Eastern Cape','Pretoria Capitals','2027-01-17',NULL,'13:30','Africa/Johannesburg','Port Elizabeth','SuperSport','https://supersport.com/cricket/tour/sa20/fixtures'),
('sa20-2027-01-18-02','SA20 2027','LEAGUE','T20','Paarl Royals','Joburg Super Kings','2027-01-18',NULL,'15:30','Africa/Johannesburg','Paarl','SuperSport','https://supersport.com/cricket/tour/sa20/fixtures'),
('sa20-2027-01-19-03','SA20 2027','LEAGUE','T20','Pretoria Capitals','Durban''s Super Giants','2027-01-19',NULL,'15:30','Africa/Johannesburg','Pretoria','SuperSport','https://supersport.com/cricket/tour/sa20/fixtures'),
('sa20-2027-01-20-04','SA20 2027','LEAGUE','T20','MI Cape Town','Joburg Super Kings','2027-01-20',NULL,'15:30','Africa/Johannesburg','Cape Town','SuperSport','https://supersport.com/cricket/tour/sa20/fixtures'),
('sa20-2027-01-21-05','SA20 2027','LEAGUE','T20','Durban''s Super Giants','Sunrisers Eastern Cape','2027-01-21',NULL,'15:30','Africa/Johannesburg','Durban','SuperSport','https://supersport.com/cricket/tour/sa20/fixtures'),
('sa20-2027-01-22-06','SA20 2027','LEAGUE','T20','MI Cape Town','Paarl Royals','2027-01-22',NULL,'15:30','Africa/Johannesburg','Cape Town','SuperSport','https://supersport.com/cricket/tour/sa20/fixtures'),
('sa20-2027-01-23-07','SA20 2027','LEAGUE','T20','Durban''s Super Giants','Pretoria Capitals','2027-01-23',NULL,'11:00','Africa/Johannesburg','Durban','SuperSport','https://supersport.com/cricket/tour/sa20/fixtures'),
('sa20-2027-01-23-08','SA20 2027','LEAGUE','T20','Joburg Super Kings','Sunrisers Eastern Cape','2027-01-23',NULL,'15:30','Africa/Johannesburg','Johannesburg','SuperSport','https://supersport.com/cricket/tour/sa20/fixtures'),
('sa20-2027-01-24-09','SA20 2027','LEAGUE','T20','Paarl Royals','MI Cape Town','2027-01-24',NULL,'13:30','Africa/Johannesburg','Paarl','SuperSport','https://supersport.com/cricket/tour/sa20/fixtures'),
('sa20-2027-01-26-10','SA20 2027','LEAGUE','T20','Pretoria Capitals','Sunrisers Eastern Cape','2027-01-26',NULL,'15:30','Africa/Johannesburg','Pretoria','SuperSport','https://supersport.com/cricket/tour/sa20/fixtures'),
('sa20-2027-01-27-11','SA20 2027','LEAGUE','T20','Durban''s Super Giants','Paarl Royals','2027-01-27',NULL,'15:30','Africa/Johannesburg','Durban','SuperSport','https://supersport.com/cricket/tour/sa20/fixtures'),
('sa20-2027-01-28-12','SA20 2027','LEAGUE','T20','Sunrisers Eastern Cape','Joburg Super Kings','2027-01-28',NULL,'15:30','Africa/Johannesburg','Port Elizabeth','SuperSport','https://supersport.com/cricket/tour/sa20/fixtures'),
('sa20-2027-01-29-13','SA20 2027','LEAGUE','T20','Paarl Royals','Pretoria Capitals','2027-01-29',NULL,'15:30','Africa/Johannesburg','Paarl','SuperSport','https://supersport.com/cricket/tour/sa20/fixtures'),
('sa20-2027-01-30-14','SA20 2027','LEAGUE','T20','Sunrisers Eastern Cape','MI Cape Town','2027-01-30',NULL,'11:00','Africa/Johannesburg','Port Elizabeth','SuperSport','https://supersport.com/cricket/tour/sa20/fixtures'),
('sa20-2027-01-30-15','SA20 2027','LEAGUE','T20','Joburg Super Kings','Durban''s Super Giants','2027-01-30',NULL,'15:30','Africa/Johannesburg','Johannesburg','SuperSport','https://supersport.com/cricket/tour/sa20/fixtures'),

-- Ranji Trophy Elite: official BCCI round schedule (first day shown; four-day range).
('ranji-2027-01-17-65','Ranji Trophy Elite 2026-27','DOMESTIC','FIRST_CLASS','Baroda','Vidarbha','2027-01-17','2027-01-20','09:30','Asia/Kolkata','BCA Stadium, Vadodara','BCCI','https://www.bcci.tv/series/domestic/1ed6526b-dcb4-4c5c-8500-a782f5cf6fc2/ranji-trophy-elite-9238'),
('ranji-2027-01-17-66','Ranji Trophy Elite 2026-27','DOMESTIC','FIRST_CLASS','Bihar','Jammu & Kashmir','2027-01-17','2027-01-20','09:30','Asia/Kolkata','Rajgir International Cricket Stadium, Rajgir','BCCI','https://www.bcci.tv/series/domestic/1ed6526b-dcb4-4c5c-8500-a782f5cf6fc2/ranji-trophy-elite-9238'),
('ranji-2027-01-17-67','Ranji Trophy Elite 2026-27','DOMESTIC','FIRST_CLASS','Madhya Pradesh','Uttar Pradesh','2027-01-17','2027-01-20','09:30','Asia/Kolkata','Holkar Stadium, Indore','BCCI','https://www.bcci.tv/series/domestic/1ed6526b-dcb4-4c5c-8500-a782f5cf6fc2/ranji-trophy-elite-9238'),
('ranji-2027-01-17-68','Ranji Trophy Elite 2026-27','DOMESTIC','FIRST_CLASS','Goa','Pondicherry','2027-01-17','2027-01-20','09:30','Asia/Kolkata','Panjim Gymkhana Ground, Panaji','BCCI','https://www.bcci.tv/series/domestic/1ed6526b-dcb4-4c5c-8500-a782f5cf6fc2/ranji-trophy-elite-9238'),
('ranji-2027-01-17-69','Ranji Trophy Elite 2026-27','DOMESTIC','FIRST_CLASS','Assam','Hyderabad','2027-01-17','2027-01-20','09:30','Asia/Kolkata','ACA Stadium, Barsapara, Guwahati','BCCI','https://www.bcci.tv/series/domestic/1ed6526b-dcb4-4c5c-8500-a782f5cf6fc2/ranji-trophy-elite-9238'),
('ranji-2027-01-17-70','Ranji Trophy Elite 2026-27','DOMESTIC','FIRST_CLASS','Karnataka','Chhattisgarh','2027-01-17','2027-01-20','09:30','Asia/Kolkata','KSCA Stadium, Belgaum','BCCI','https://www.bcci.tv/series/domestic/1ed6526b-dcb4-4c5c-8500-a782f5cf6fc2/ranji-trophy-elite-9238'),
('ranji-2027-01-17-72','Ranji Trophy Elite 2026-27','DOMESTIC','FIRST_CLASS','Andhra','Saurashtra','2027-01-17','2027-01-20','09:30','Asia/Kolkata','ACA-VDCA Stadium, Visakhapatnam','BCCI','https://www.bcci.tv/series/domestic/1ed6526b-dcb4-4c5c-8500-a782f5cf6fc2/ranji-trophy-elite-9238'),
('ranji-2027-01-17-73','Ranji Trophy Elite 2026-27','DOMESTIC','FIRST_CLASS','Jharkhand','Services','2027-01-17','2027-01-20','09:30','Asia/Kolkata','Keenan Stadium, Jamshedpur','BCCI','https://www.bcci.tv/series/domestic/1ed6526b-dcb4-4c5c-8500-a782f5cf6fc2/ranji-trophy-elite-9238'),
('ranji-2027-01-17-74','Ranji Trophy Elite 2026-27','DOMESTIC','FIRST_CLASS','Gujarat','Bengal','2027-01-17','2027-01-20','09:30','Asia/Kolkata','Ahmedabad','BCCI','https://www.bcci.tv/series/domestic/1ed6526b-dcb4-4c5c-8500-a782f5cf6fc2/ranji-trophy-elite-9238'),
('ranji-2027-01-17-75','Ranji Trophy Elite 2026-27','DOMESTIC','FIRST_CLASS','Odisha','Delhi','2027-01-17','2027-01-20','09:30','Asia/Kolkata','Barabati Stadium, Cuttack','BCCI','https://www.bcci.tv/series/domestic/1ed6526b-dcb4-4c5c-8500-a782f5cf6fc2/ranji-trophy-elite-9238'),
('ranji-2027-01-17-76','Ranji Trophy Elite 2026-27','DOMESTIC','FIRST_CLASS','Maharashtra','Kerala','2027-01-17','2027-01-20','09:30','Asia/Kolkata','MCA Cricket Stadium, Pune','BCCI','https://www.bcci.tv/series/domestic/1ed6526b-dcb4-4c5c-8500-a782f5cf6fc2/ranji-trophy-elite-9238'),
('ranji-2027-01-17-78','Ranji Trophy Elite 2026-27','DOMESTIC','FIRST_CLASS','Mumbai','Uttarakhand','2027-01-17','2027-01-20','09:30','Asia/Kolkata','Sharad Pawar Cricket Academy, Mumbai','BCCI','https://www.bcci.tv/series/domestic/1ed6526b-dcb4-4c5c-8500-a782f5cf6fc2/ranji-trophy-elite-9238')
ON CONFLICT (fixture_key) DO UPDATE SET
 tournament=EXCLUDED.tournament, category=EXCLUDED.category, format=EXCLUDED.format,
 team_a=EXCLUDED.team_a, team_b=EXCLUDED.team_b, match_date=EXCLUDED.match_date,
 end_date=EXCLUDED.end_date, start_time=EXCLUDED.start_time, time_zone=EXCLUDED.time_zone,
 venue=EXCLUDED.venue, source_name=EXCLUDED.source_name, source_url=EXCLUDED.source_url,
 updated_at=NOW();

-- Super Smash January league games and playoffs. All times are IST; grounds from NZ Cricket fixture listings.
INSERT INTO public.cricket_fixtures
(fixture_key,tournament,category,format,team_a,team_b,match_date,start_time,time_zone,venue,source_name,source_url)
VALUES
('ss-2027-01-02-07','Super Smash 2026-27','LEAGUE','T20','Central Stags','Canterbury Kings','2027-01-02','08:15','Asia/Kolkata','Pukekura Park, New Plymouth','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-02-08','Super Smash 2026-27','LEAGUE','T20','Northern Brave','Auckland Aces','2027-01-02','08:15','Asia/Kolkata','Seddon Park, Hamilton','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-02-09','Super Smash 2026-27','LEAGUE','T20','Wellington Firebirds','Otago Volts','2027-01-02','08:45','Asia/Kolkata','Basin Reserve, Wellington','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-04-10','Super Smash 2026-27','LEAGUE','T20','Wellington Firebirds','Northern Brave','2027-01-04','07:30','Asia/Kolkata','Basin Reserve, Wellington','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-04-11','Super Smash 2026-27','LEAGUE','T20','Auckland Aces','Central Stags','2027-01-04','08:55','Asia/Kolkata','Eden Park Outer Oval, Auckland','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-04-12','Super Smash 2026-27','LEAGUE','T20','Canterbury Kings','Otago Volts','2027-01-04','10:15','Asia/Kolkata','Hagley Oval, Christchurch','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-07-13','Super Smash 2026-27','LEAGUE','T20','Canterbury Kings','Northern Brave','2027-01-07','08:15','Asia/Kolkata','Hagley Oval, Christchurch','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-07-14','Super Smash 2026-27','LEAGUE','T20','Wellington Firebirds','Central Stags','2027-01-07','08:45','Asia/Kolkata','Basin Reserve, Wellington','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-07-15','Super Smash 2026-27','LEAGUE','T20','Otago Volts','Auckland Aces','2027-01-07','08:50','Asia/Kolkata','University Oval, Dunedin','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-10-16','Super Smash 2026-27','LEAGUE','T20','Central Stags','Auckland Aces','2027-01-10','08:15','Asia/Kolkata','Saxton Oval, Nelson','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-10-17','Super Smash 2026-27','LEAGUE','T20','Otago Volts','Northern Brave','2027-01-10','08:50','Asia/Kolkata','University Oval, Dunedin','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-10-18','Super Smash 2026-27','LEAGUE','T20','Canterbury Kings','Wellington Firebirds','2027-01-10','10:15','Asia/Kolkata','Hagley Oval, Christchurch','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-14-19','Super Smash 2026-27','LEAGUE','T20','Northern Brave','Otago Volts','2027-01-14','08:15','Asia/Kolkata','Bay Oval, Mount Maunganui','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-14-20','Super Smash 2026-27','LEAGUE','T20','Auckland Aces','Wellington Firebirds','2027-01-14','08:55','Asia/Kolkata','Eden Park Outer Oval, Auckland','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-14-21','Super Smash 2026-27','LEAGUE','T20','Canterbury Kings','Central Stags','2027-01-14','10:15','Asia/Kolkata','Hagley Oval, Christchurch','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-17-22','Super Smash 2026-27','LEAGUE','T20','Central Stags','Otago Volts','2027-01-17','08:15','Asia/Kolkata','Pukekura Park, New Plymouth','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-17-23','Super Smash 2026-27','LEAGUE','T20','Auckland Aces','Canterbury Kings','2027-01-17','08:55','Asia/Kolkata','Eden Park Outer Oval, Auckland','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-17-24','Super Smash 2026-27','LEAGUE','T20','Northern Brave','Wellington Firebirds','2027-01-17','10:15','Asia/Kolkata','Seddon Park, Hamilton','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-21-25','Super Smash 2026-27','LEAGUE','T20','Wellington Firebirds','Canterbury Kings','2027-01-21','07:30','Asia/Kolkata','Basin Reserve, Wellington','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-21-26','Super Smash 2026-27','LEAGUE','T20','Auckland Aces','Otago Volts','2027-01-21','08:45','Asia/Kolkata','Eden Park Outer Oval, Auckland','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-21-27','Super Smash 2026-27','LEAGUE','T20','Central Stags','Northern Brave','2027-01-21','09:00','Asia/Kolkata','McLean Park, Napier','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-24-28','Super Smash 2026-27','LEAGUE','T20','Wellington Firebirds','Auckland Aces','2027-01-24','07:30','Asia/Kolkata','Basin Reserve, Wellington','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-24-29','Super Smash 2026-27','LEAGUE','T20','Otago Volts','Central Stags','2027-01-24','08:30','Asia/Kolkata','University Oval, Dunedin','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-24-30','Super Smash 2026-27','LEAGUE','T20','Northern Brave','Canterbury Kings','2027-01-24','10:15','Asia/Kolkata','Seddon Park, Hamilton','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-28-elim','Super Smash 2026-27','LEAGUE','T20','Eliminator qualifier 2','Eliminator qualifier 3','2027-01-28','08:45','Asia/Kolkata','Eden Park Outer Oval, Auckland','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html'),
('ss-2027-01-30-final','Super Smash 2026-27','LEAGUE','T20','Top qualifier','Eliminator winner','2027-01-30','08:45','Asia/Kolkata','Eden Park Outer Oval, Auckland','NZ Cricket fixture archive','https://archive.nzc.nz/Events/Super_Smash_2026-27.html')
ON CONFLICT (fixture_key) DO UPDATE SET
 team_a=EXCLUDED.team_a, team_b=EXCLUDED.team_b, match_date=EXCLUDED.match_date,
 start_time=EXCLUDED.start_time, venue=EXCLUDED.venue, updated_at=NOW();

-- Vijay Hazare Trophy 2026-27 January knockout dates. Qualified teams are determined by the group standings.
INSERT INTO public.cricket_fixtures
(fixture_key,tournament,category,format,team_a,team_b,match_date,start_time,time_zone,venue,source_name,source_url)
VALUES
('vht-2027-01-02-qf1','Vijay Hazare Trophy Elite 2026-27','DOMESTIC','LIST_A','Group A 1st','Group C 2nd','2027-01-02','09:00','Asia/Kolkata','Visakhapatnam (ground TBC)','Vijay Hazare schedule','https://vijayhazaretrophy.com/vijay-hazare-trophy-2026-27-schedule/'),
('vht-2027-01-02-qf2','Vijay Hazare Trophy Elite 2026-27','DOMESTIC','LIST_A','Group B 1st','Group D 2nd','2027-01-02','09:00','Asia/Kolkata','Visakhapatnam (ground TBC)','Vijay Hazare schedule','https://vijayhazaretrophy.com/vijay-hazare-trophy-2026-27-schedule/'),
('vht-2027-01-03-qf3','Vijay Hazare Trophy Elite 2026-27','DOMESTIC','LIST_A','Group C 1st','Group A 2nd','2027-01-03','09:00','Asia/Kolkata','Visakhapatnam (ground TBC)','Vijay Hazare schedule','https://vijayhazaretrophy.com/vijay-hazare-trophy-2026-27-schedule/'),
('vht-2027-01-03-qf4','Vijay Hazare Trophy Elite 2026-27','DOMESTIC','LIST_A','Group D 1st','Group B 2nd','2027-01-03','09:00','Asia/Kolkata','Visakhapatnam (ground TBC)','Vijay Hazare schedule','https://vijayhazaretrophy.com/vijay-hazare-trophy-2026-27-schedule/'),
('vht-2027-01-05-sf1','Vijay Hazare Trophy Elite 2026-27','DOMESTIC','LIST_A','Quarter-final winner 1','Quarter-final winner 4','2027-01-05','09:00','Asia/Kolkata','Visakhapatnam (ground TBC)','Vijay Hazare schedule','https://vijayhazaretrophy.com/vijay-hazare-trophy-2026-27-schedule/'),
('vht-2027-01-06-sf2','Vijay Hazare Trophy Elite 2026-27','DOMESTIC','LIST_A','Quarter-final winner 2','Quarter-final winner 3','2027-01-06','09:00','Asia/Kolkata','Visakhapatnam (ground TBC)','Vijay Hazare schedule','https://vijayhazaretrophy.com/vijay-hazare-trophy-2026-27-schedule/'),
('vht-2027-01-08-final','Vijay Hazare Trophy Elite 2026-27','DOMESTIC','LIST_A','Semi-final winner 1','Semi-final winner 2','2027-01-08','09:00','Asia/Kolkata','Visakhapatnam (ground TBC)','Vijay Hazare schedule','https://vijayhazaretrophy.com/vijay-hazare-trophy-2026-27-schedule/')
ON CONFLICT (fixture_key) DO UPDATE SET
 team_a=EXCLUDED.team_a, team_b=EXCLUDED.team_b, match_date=EXCLUDED.match_date,
 start_time=EXCLUDED.start_time, venue=EXCLUDED.venue, updated_at=NOW();
