/*
 * Generated from Exercism problem-specifications (MIT License) by
 * tools/generate_tests.py. Do not edit by hand.
 * קובץ זה נוצר אוטומטית. אל תערכו אותו ידנית.
 */

#include <stdlib.h>
#include <string.h>

#include "ladder.h"
#include "leap.h"

static void test_year_not_divisible_by_4_is_not_a_leap_year(void) {
    ASSERT_FALSE(leap_year(2015));
}

static void test_year_divisible_by_2_not_divisible_by_4_is_not_a_leap_year(void) {
    ASSERT_FALSE(leap_year(1970));
}

static void test_year_divisible_by_4_not_divisible_by_100_is_a_leap_year(void) {
    ASSERT_TRUE(leap_year(1996));
}

static void test_year_divisible_by_4_and_5_is_still_a_leap_year(void) {
    ASSERT_TRUE(leap_year(1960));
}

static void test_year_divisible_by_100_not_divisible_by_400_is_not_a_leap_year(void) {
    ASSERT_FALSE(leap_year(2100));
}

static void test_year_divisible_by_100_but_not_by_3_is_still_not_a_leap_year(void) {
    ASSERT_FALSE(leap_year(1900));
}

static void test_year_divisible_by_400_is_a_leap_year(void) {
    ASSERT_TRUE(leap_year(2000));
}

static void test_year_divisible_by_400_but_not_by_125_is_still_a_leap_year(void) {
    ASSERT_TRUE(leap_year(2400));
}

static void test_year_divisible_by_200_not_divisible_by_400_is_not_a_leap_year(void) {
    ASSERT_FALSE(leap_year(1800));
}

int main(void) {
    RUN_TEST(test_year_not_divisible_by_4_is_not_a_leap_year, "year not divisible by 4 is not a leap year");
    RUN_TEST(test_year_divisible_by_2_not_divisible_by_4_is_not_a_leap_year, "year divisible by 2, not divisible by 4 is not a leap year");
    RUN_TEST(test_year_divisible_by_4_not_divisible_by_100_is_a_leap_year, "year divisible by 4, not divisible by 100 is a leap year");
    RUN_TEST(test_year_divisible_by_4_and_5_is_still_a_leap_year, "year divisible by 4 and 5 is still a leap year");
    RUN_TEST(test_year_divisible_by_100_not_divisible_by_400_is_not_a_leap_year, "year divisible by 100, not divisible by 400 is not a leap year");
    RUN_TEST(test_year_divisible_by_100_but_not_by_3_is_still_not_a_leap_year, "year divisible by 100 but not by 3 is still not a leap year");
    RUN_TEST(test_year_divisible_by_400_is_a_leap_year, "year divisible by 400 is a leap year");
    RUN_TEST(test_year_divisible_by_400_but_not_by_125_is_still_a_leap_year, "year divisible by 400 but not by 125 is still a leap year");
    RUN_TEST(test_year_divisible_by_200_not_divisible_by_400_is_not_a_leap_year, "year divisible by 200, not divisible by 400 is not a leap year");
    return ladder_done();
}
